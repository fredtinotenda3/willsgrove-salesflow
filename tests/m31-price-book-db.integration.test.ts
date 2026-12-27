import { describe, it, expect, beforeAll, afterAll } from "vitest";
import ExcelJS from "exceljs";

/**
 * Milestone 31 -- the price-book import against a real database: source
 * separation, provenance, one-transaction rollback, idempotent re-import and
 * historical order values.
 *
 * OFF BY DEFAULT, like every other *-db.integration test here:
 *   RUN_DB_INTEGRATION_TESTS=1 npm test   (never against production)
 * Self-contained: it creates its own administrator, products (made-up names
 * and codes M31T*, so no real product can match them), price list, customer
 * and order, all marked demo where the schema allows, and removes them after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M31T${Date.now().toString(36).toUpperCase()}`;

async function xlsx(rows: (string | number | null)[][]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  for (const r of rows) ws.addRow(r);
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

describe.skipIf(!RUN)("M31 price books against the database", () => {
  let adminId = "";
  let listId = "";
  let customerId = "";
  const ids: Record<string, string> = {};
  const code = (k: string) => `${TAG}${k}`;

  // Catalogue: names nobody else has.
  const catalogue: [string, string, string | null][] = [
    ["A", "Zylofruit Per Kg", "KG"],
    ["B", "Zylofruit 500G Pnt", "PNT"],
    ["C", "Zylofruits Kg", "KG"], // same product as A under another SAP code (catalogue duplicate)
    ["D", "Qornveg - Half", "EA"],
    ["E", "Brixleaf Bunch", "BUNCH"],
    ["F", "Brixleaf 1Kg", null], // no unit: a cost can never be loaded for it
  ];

  async function sellingBook(prices: Record<string, number | null>) {
    return xlsx([
      ["willsgroove price book"],
      ["Order Code", "Name", "Supplier", "Nett Cost"],
      ["900001", "ZYLOFRUIT P/KG", "WILFARUSD", prices.perKg ?? null],
      ["900002", "ZYLOFRUIT PNT 500G", "WILFARUSD", prices.pnt ?? null],
      ["900003", "1/2 QORNVEG", "WILFARUSD", prices.half ?? null],
      ["900004", "BRIXLEAF", "WILFARUSD", prices.brix ?? null], // no pack word: only a person may decide
      ["900005", "ZYLOFRUIT 250G", "WILFARUSD", 0.001], // placeholder
    ]);
  }

  async function buyingBook(costs: Record<string, number | null>, extra: (string | number | null)[][] = []) {
    return xlsx([
      ["ItemCode", "Description", "Item_Group", "WhsCode", "Total_Qty", "Avg_Selling_Price", "Avg_Cost"],
      [code("A"), "Zylofruit Per Kg", "Fruits", "Harare", 10, 99.99, costs.A ?? null],
      [code("B"), "Zylofruit 500G Pnt", "Fruits", "Harare", 10, 99.99, costs.B ?? null],
      [code("E"), "Brixleaf Bunch", "Veg", "Harare", 10, 99.99, costs.E ?? null],
      ...extra,
    ]);
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const admin = await prisma.user.create({ data: { name: "M31 test admin", email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } });
    adminId = admin.id;
    for (const [k, name, unit] of catalogue) {
      const p = await prisma.product.create({ data: { sapItemCode: code(k), itemName: name, unitOfMeasure: unit, category: "Fruits", isDemo: false }, select: { id: true } });
      ids[k] = p.id;
    }
    const list = await prisma.priceList.create({ data: { code: `${TAG}-USD`, name: "M31 test list", currencyCode: "USD", isDemo: true }, select: { id: true } });
    listId = list.id;
    const customer = await prisma.customer.create({ data: { name: `${TAG} customer`, currencyCode: "USD", priceListId: listId, isDemo: true }, select: { id: true } });
    customerId = customer.id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const productIds = Object.values(ids);
    const orders = await prisma.customerOrder.findMany({ where: { customerId }, select: { id: true } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders.map((o) => o.id) } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders.map((o) => o.id) } } });
    await prisma.customerOrder.deleteMany({ where: { customerId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.priceLink.deleteMany({ where: { priceListId: listId } });
    await prisma.priceListEntry.deleteMany({ where: { priceListId: listId } });
    await prisma.priceList.deleteMany({ where: { id: listId } });
    await prisma.productCost.deleteMany({ where: { productId: { in: productIds } } });
    await prisma.productCostImportBatch.deleteMany({ where: { importedById: adminId } });
    await prisma.priceSheetAlias.deleteMany({ where: { productId: { in: productIds } } });
    await prisma.product.deleteMany({ where: { id: { in: productIds } } });
  });

  async function read(bytes: Uint8Array, name: string) {
    const { readPriceBook } = await import("@/lib/pricing/sheet-file");
    const book = await readPriceBook(bytes, name);
    if (!book.ok) throw new Error(book.message);
    return book;
  }

  it("refuses to load either book into the other tab", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const selling = await read(await sellingBook({ perKg: 2 }), "selling.xlsx");
    const buying = await read(await buyingBook({ A: 1.4 }), "buying.xlsx");
    const a = await svc.planPriceBook(buying, { kind: "SELLING", priceListId: listId });
    const b = await svc.planPriceBook(selling, { kind: "BUYING" });
    expect(a.ok).toBe(false);
    expect(b.ok).toBe(false);
  });

  it("selling book: writes only HIGH rows (plus catalogue duplicates), with provenance; a re-import changes nothing", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    const book = await read(await sellingBook({ perKg: 2, pnt: 1.25, half: 0.43, brix: 0.5 }), "selling.xlsx");
    const plan = await svc.planPriceBook(book, { kind: "SELLING", priceListId: listId });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const byRow = new Map(plan.plan.rows.map((r) => [r.rowNumber, r]));
    expect(byRow.get(3)).toMatchObject({ outcome: "APPLY", method: "EXACT_IDENTITY" });
    // A and C are the same product under two SAP codes: one is the row's product, the other an equivalent (the plainer name leads).
    const row3 = byRow.get(3)!;
    expect([row3.product!.code, ...row3.equivalents.map((e) => e.code)].sort()).toEqual([code("A"), code("C")].sort());
    expect(byRow.get(4)).toMatchObject({ outcome: "APPLY" });
    expect(byRow.get(5)).toMatchObject({ outcome: "APPLY" }); // 1/2 QORNVEG = Qornveg - Half, unit EA fits
    expect(byRow.get(6)!.outcome).not.toBe("APPLY"); // BRIXLEAF: not identical to "Brixleaf Bunch"
    expect(byRow.get(7)).toMatchObject({ outcome: "INVALID" });

    const r = await svc.applyPriceBook({ book, target: { kind: "SELLING", priceListId: listId }, effectiveFrom: "2026-12-01", decisions: [], saveAliases: true, via: "SCRIPT" }, adminId);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.created).toBe(4); // A, C (duplicate of A), B, D
    const entries = await prisma.priceListEntry.findMany({ where: { priceListId: listId }, select: { productId: true, unitPrice: true, source: true, provenance: true } });
    const price = (k: string) => entries.find((e) => e.productId === ids[k])?.unitPrice.toFixed(4);
    expect(price("A")).toBe("2.0000");
    expect(price("C")).toBe("2.0000");
    expect(price("B")).toBe("1.2500");
    expect(price("D")).toBe("0.4300");
    expect(price("E")).toBeUndefined(); // MEDIUM row: never written without a person
    expect(entries.every((e) => e.source === "PRICE_BOOK")).toBe(true);
    const prov = entries.find((e) => e.productId === row3.product!.id)!.provenance as Record<string, unknown>;
    expect(prov).toMatchObject({ book: "SELLING", row: 3, sourceDescription: "ZYLOFRUIT P/KG", sourceCode: "900001", importedPrice: "2.0000", method: "EXACT_IDENTITY", decidedBy: "ENGINE", sha256: book.sha256 });
    expect((entries.find((e) => e.productId === row3.equivalents[0].id)!.provenance as Record<string, unknown>).equivalentOf).toBe(row3.product!.code);

    const again = await svc.applyPriceBook({ book, target: { kind: "SELLING", priceListId: listId }, effectiveFrom: "2026-12-01", decisions: [], saveAliases: true, via: "SCRIPT" }, adminId);
    expect(again.ok && again.unchanged).toBe(4);
    expect(again.ok && again.created + again.changed).toBe(0);
    expect(await prisma.priceListEntry.count({ where: { priceListId: listId } })).toBe(4);
  });

  it("a person's decision is written as such and remembered; the browser cannot set the price", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    const book = await read(await sellingBook({ perKg: 2, pnt: 1.25, half: 0.43, brix: 0.5 }), "selling.xlsx");
    const r = await svc.applyPriceBook({ book, target: { kind: "SELLING", priceListId: listId }, effectiveFrom: "2026-12-01", decisions: [{ rowNumber: 6, productId: ids.E }], saveAliases: true, via: "SCRIPT" }, adminId);
    expect(r.ok).toBe(true);
    const e = await prisma.priceListEntry.findFirst({ where: { priceListId: listId, productId: ids.E }, select: { unitPrice: true, provenance: true } });
    expect(e?.unitPrice.toFixed(4)).toBe("0.5000"); // the book's value for row 6
    expect(e?.provenance).toMatchObject({ decidedBy: "PERSON", row: 6, confirmedProductCode: code("E") });
    const alias = await prisma.priceSheetAlias.findFirst({ where: { productId: ids.E }, select: { confirmedAt: true } });
    expect(alias?.confirmedAt).not.toBeNull(); // confirmed by a person in M31: trusted next time
    // A decision for an unusable row is refused outright.
    const bad = await svc.applyPriceBook({ book, target: { kind: "SELLING", priceListId: listId }, decisions: [{ rowNumber: 7, productId: ids.B }], saveAliases: false, via: "SCRIPT" }, adminId);
    expect(bad.ok).toBe(false);
  });

  it("a name remembered before M31 (no confirmedAt) only proposes; it never writes a price", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    const old = await prisma.priceSheetAlias.create({ data: { aliasKey: "ZYLOFRUIT PNT 500G", sheetName: "ZYLOFRUIT PNT 500G", productId: ids.D, createdById: adminId } });
    const book = await read(await sellingBook({ perKg: 2, pnt: 1.25, half: 0.43 }), "selling.xlsx");
    const plan = await svc.planPriceBook(book, { kind: "SELLING", priceListId: listId });
    expect(plan.ok && plan.plan.rows.find((r) => r.rowNumber === 4)).toMatchObject({ outcome: "CONFIRM", method: "ALIAS", product: { code: code("D") } });
    await prisma.priceSheetAlias.delete({ where: { id: old.id } });
  });

  it("a person choosing a product another row only reached as a 'same product' copy wins; two direct claims are refused", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    const book = await read(await sellingBook({ perKg: 2, pnt: 1.25, half: 0.43, brix: 0.77 }), "selling.xlsx");
    const plan = await svc.planPriceBook(book, { kind: "SELLING", priceListId: listId });
    if (!plan.ok) throw new Error(plan.message);
    const row3 = plan.plan.rows.find((r) => r.rowNumber === 3)!;
    const copy = row3.equivalents[0]; // A or C, whichever is the automatic copy
    const r = await svc.applyPriceBook({ book, target: { kind: "SELLING", priceListId: listId }, effectiveFrom: "2026-12-01", decisions: [{ rowNumber: 6, productId: copy.id }], saveAliases: false, via: "SCRIPT" }, adminId);
    expect(r.ok).toBe(true);
    const e = await prisma.priceListEntry.findFirst({ where: { priceListId: listId, productId: copy.id }, orderBy: { validFrom: "desc" }, select: { unitPrice: true, provenance: true } });
    expect(e?.unitPrice.toFixed(4)).toBe("0.7700"); // row 6's price, chosen by a person
    expect(e?.provenance).toMatchObject({ decidedBy: "PERSON", row: 6 });
    // Two rows setting the same product directly: refused, nothing saved.
    const clash = await svc.applyPriceBook({ book, target: { kind: "SELLING", priceListId: listId }, effectiveFrom: "2026-12-01", decisions: [{ rowNumber: 6, productId: row3.product!.id }], saveAliases: false, via: "SCRIPT" }, adminId);
    expect(clash.ok).toBe(false);
    if (!clash.ok) expect(clash.message).toMatch(/would both set/);
    // Put the copy back on row 3's price for the tests that follow.
    await svc.applyPriceBook({ book, target: { kind: "SELLING", priceListId: listId }, effectiveFrom: "2026-12-01", decisions: [{ rowNumber: 6, productId: ids.E }], saveAliases: false, via: "SCRIPT" }, adminId);
    const back = await prisma.priceListEntry.findFirst({ where: { priceListId: listId, productId: copy.id }, orderBy: { validFrom: "desc" }, select: { unitPrice: true } });
    expect(back?.unitPrice.toFixed(4)).toBe("2.0000");
  });

  it("buying book: costs by SAP code only, never from Avg_Selling_Price, never copied to look-alikes; selling prices untouched", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    const sellingBefore = await prisma.priceListEntry.findMany({ where: { priceListId: listId }, orderBy: { id: "asc" }, select: { id: true, unitPrice: true } });
    const book = await read(await buyingBook({ A: 1.4, B: 0.8, E: null }), "buying.xlsx");
    const r = await svc.applyPriceBook({ book, target: { kind: "BUYING" }, effectiveFrom: "2026-12-01", decisions: [], saveAliases: false, via: "SCRIPT" }, adminId);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const costs = await prisma.productCost.findMany({ where: { productId: { in: Object.values(ids) } }, select: { productId: true, unitCost: true, unitOfMeasure: true, source: true, importBatchId: true, provenance: true } });
    expect(costs.map((c) => [c.productId, c.unitCost.toFixed(4)]).sort()).toEqual([[ids.A, "1.4000"], [ids.B, "0.8000"]].sort());
    // C has the same description as A but its own SAP code: it gets no cost from A's row.
    expect(costs.some((c) => c.productId === ids.C)).toBe(false);
    // E's cost cell is empty: no cost, and certainly not its selling price or the Avg_Selling_Price column.
    expect(costs.some((c) => c.productId === ids.E)).toBe(false);
    expect(costs.every((c) => c.unitCost.toFixed(4) !== "99.9900")).toBe(true);
    expect(costs.every((c) => c.source === "IMPORT" && c.importBatchId === r.batchId)).toBe(true);
    expect(costs.find((c) => c.productId === ids.A)!.provenance).toMatchObject({ book: "BUYING", method: "SAP_CODE", sourceCode: code("A"), importedPrice: "1.4000" });
    expect(costs.find((c) => c.productId === ids.A)!.unitOfMeasure).toBe("KG");
    const sellingAfter = await prisma.priceListEntry.findMany({ where: { priceListId: listId }, orderBy: { id: "asc" }, select: { id: true, unitPrice: true } });
    expect(sellingAfter.map((e) => [e.id, e.unitPrice.toString()])).toEqual(sellingBefore.map((e) => [e.id, e.unitPrice.toString()]));
    // Re-import: nothing new.
    const again = await svc.applyPriceBook({ book, target: { kind: "BUYING" }, effectiveFrom: "2026-12-01", decisions: [], saveAliases: false, via: "SCRIPT" }, adminId);
    expect(again.ok && again.unchanged).toBe(2);
    expect(await prisma.productCost.count({ where: { productId: { in: Object.values(ids) } } })).toBe(2);
  });

  it("a refused buying row saves nothing (no batch, no costs, no audit)", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    const before = { costs: await prisma.productCost.count(), batches: await prisma.productCostImportBatch.count(), audits: await prisma.auditEvent.count({ where: { action: "PRICE_BOOK_APPLIED" } }) };
    // New costs for A and B (would be written first), then a person picks F, which has no unit: refused mid-way.
    const book = await read(await buyingBook({ A: 1.5, B: 0.9 }, [[code("F"), "Brixleaf 1Kg", "Veg", "Harare", 1, 9, 0.7]]), "buying2.xlsx");
    const r = await svc.applyPriceBook({ book, target: { kind: "BUYING" }, effectiveFrom: "2026-12-02", decisions: [{ rowNumber: 5, productId: ids.F }], saveAliases: false, via: "SCRIPT" }, adminId);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/Nothing was saved/);
    expect(await prisma.productCost.count()).toBe(before.costs);
    expect(await prisma.productCostImportBatch.count()).toBe(before.batches);
    expect(await prisma.auditEvent.count({ where: { action: "PRICE_BOOK_APPLIED" } })).toBe(before.audits);
    const a = await prisma.productCost.findFirst({ where: { productId: ids.A }, orderBy: { enteredAt: "desc" }, select: { unitCost: true } });
    expect(a?.unitCost.toFixed(4)).toBe("1.4000");
  });

  it("a failure part-way through a selling book rolls back the rows already written", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    // B already has a price starting in the future: the book may not slip a price in before it.
    const future = await prisma.priceListEntry.create({ data: { priceListId: listId, productId: ids.B, sapItemCodeSnapshot: code("B"), unitPrice: "1.9", validFrom: new Date("2027-01-01T00:00:00Z"), source: "MANUAL" }, select: { id: true } });
    const before = await prisma.priceListEntry.findMany({ where: { priceListId: listId }, orderBy: { id: "asc" }, select: { id: true, unitPrice: true, validTo: true } });
    const audits = await prisma.auditEvent.count({ where: { action: "PRICE_BOOK_APPLIED" } });
    // Row 3 (A, and its duplicate C) is written first with a new price; row 4 (B) is then refused.
    const book = await read(await sellingBook({ perKg: 2.2, pnt: 1.3, half: 0.43 }), "selling3.xlsx");
    const r = await svc.applyPriceBook({ book, target: { kind: "SELLING", priceListId: listId }, effectiveFrom: "2026-12-20", decisions: [], saveAliases: false, via: "SCRIPT" }, adminId);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/Nothing was saved\. Row 4/);
    const after = await prisma.priceListEntry.findMany({ where: { priceListId: listId }, orderBy: { id: "asc" }, select: { id: true, unitPrice: true, validTo: true } });
    expect(after.map((e) => [e.id, e.unitPrice.toString(), e.validTo?.toISOString() ?? null])).toEqual(before.map((e) => [e.id, e.unitPrice.toString(), e.validTo?.toISOString() ?? null]));
    expect(await prisma.auditEvent.count({ where: { action: "PRICE_BOOK_APPLIED" } })).toBe(audits);
    await prisma.priceListEntry.delete({ where: { id: future.id } });
  });

  it("a later price book never changes an order already made", async () => {
    const svc = await import("@/lib/pricing/price-admin");
    const { prisma } = await import("@/lib/prisma");
    const { createOrderCore, generateOrderReference } = await import("@/lib/orders");
    const order = await prisma.$transaction((tx) =>
      createOrderCore(tx, generateOrderReference(), { customerId, source: "MANUAL", orderDate: "2026-12-17", lines: [{ originalProductDescription: "Zylofruit", productId: ids.A, requestedQuantity: "10", requestedUnitCode: "KG" }] } as never, adminId, true),
    );
    const before = await prisma.orderLine.findFirst({ where: { orderId: order.id }, select: { customerUnitPrice: true, unitCost: true, unitCostSource: true } });
    expect(before?.customerUnitPrice?.toFixed(4)).toBe("2.0000"); // from the Selling Price tab
    expect(before?.unitCost?.toFixed(4)).toBe("1.4000"); // from the Buying Cost tab
    expect(before?.unitCostSource).toBe("BUYING_COST");

    const s = await svc.applyPriceBook({ book: await read(await sellingBook({ perKg: 2.65, pnt: 1.25, half: 0.43 }), "s2.xlsx"), target: { kind: "SELLING", priceListId: listId }, effectiveFrom: "2026-12-17", decisions: [], saveAliases: false, via: "SCRIPT" }, adminId);
    const b = await svc.applyPriceBook({ book: await read(await buyingBook({ A: 1.6, B: 0.8 }), "b2.xlsx"), target: { kind: "BUYING" }, effectiveFrom: "2026-12-17", decisions: [], saveAliases: false, via: "SCRIPT" }, adminId);
    expect(s.ok && s.changed).toBeGreaterThan(0);
    expect(b.ok && b.changed).toBeGreaterThan(0);
    const after = await prisma.orderLine.findFirst({ where: { orderId: order.id }, select: { customerUnitPrice: true, unitCost: true } });
    expect(after?.customerUnitPrice?.toFixed(4)).toBe("2.0000");
    expect(after?.unitCost?.toFixed(4)).toBe("1.4000");
    // The old price stays on record, ended the day before the new one.
    const history = await prisma.priceListEntry.findMany({ where: { priceListId: listId, productId: ids.A }, orderBy: { validFrom: "asc" }, select: { unitPrice: true, validTo: true } });
    expect(history.map((h) => h.unitPrice.toFixed(4))).toEqual(["2.0000", "2.6500"]);
    expect(history[0].validTo?.toISOString().slice(0, 10)).toBe("2026-12-16");
  });

  it("M63: a SAP-coded list prices each product by its code, and settles 'same price as' links", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { readPriceBook } = await import("@/lib/pricing/sheet-file");
    const svc = await import("@/lib/pricing/price-admin");
    const list = await prisma.priceList.create({ data: { code: `${TAG}-L2`, name: "M63 links", currencyCode: "USD", isDemo: true }, select: { id: true } });
    const target = { kind: "SELLING" as const, priceListId: list.id };
    const book = async (a: string, c: string) => {
      const b = await readPriceBook(new TextEncoder().encode(`CODE,ITEM DESCRIPTION,UNIT,SELLING PRICE\r\n${code("A")},Zylofruit Per Kg,KG,${a}\r\n${code("C")},Zylofruits Kg,KG,${c}\r\n`), "selling.csv");
      if (!b.ok) throw new Error(b.message);
      return b;
    };
    const apply = async (b: Awaited<ReturnType<typeof book>>) => svc.applyPriceBook({ book: b, target, decisions: [], saveAliases: true, via: "SCREEN" }, adminId);
    const now = async () => Object.fromEntries((await prisma.priceListEntry.findMany({ where: { priceListId: list.id, validTo: null } })).map((e) => [e.productId === ids.A ? "A" : "C", e.unitPrice.toFixed(2)]));
    try {
      await prisma.priceLink.create({ data: { priceListId: list.id, productId: ids.C!, leaderProductId: ids.A!, createdById: adminId } });
      expect(await apply(await book("1.80", "1.80"))).toMatchObject({ ok: true });
      expect([await now(), await prisma.priceLink.count({ where: { priceListId: list.id } })]).toEqual([{ A: "1.80", C: "1.80" }, 1]); // same price: still linked
      expect(await apply(await book("1.80", "1.20"))).toMatchObject({ ok: true });
      expect([await now(), await prisma.priceLink.count({ where: { priceListId: list.id } })]).toEqual([{ A: "1.80", C: "1.20" }, 0]);
      expect(await prisma.auditEvent.count({ where: { action: "PRICE_LINK_REMOVED", entityId: ids.C } })).toBe(1);
    } finally {
      await prisma.priceLink.deleteMany({ where: { priceListId: list.id } });
      await prisma.priceListEntry.deleteMany({ where: { priceListId: list.id } });
      await prisma.priceList.delete({ where: { id: list.id } });
    }
  });
});
