import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Milestone 63 on the database: an invoice is verified against an order whose lines hold the wrong product and unit; the
 * catalogue built from that invoice corrects products, prices and the order, and the comparison can then be confirmed.
 * All data is synthetic. OFF BY DEFAULT.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M63T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m63-"));
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-only-secret";
const NUM = `8${String(Date.now()).slice(-7)}`;

type Inv = { number: string; po: string; rows: [code: string, description: string, unit: string, qty: string, price: string][] };

async function sapPdf(invoices: Inv[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Courier);
  for (const inv of invoices) {
    const totals = inv.rows.map(([, , , q, p]) => (Number(q) * Number(p)).toFixed(2));
    const sum = totals.reduce((s, t) => s + Number(t), 0).toFixed(2);
    const lines = [
      "                                                  FISCAL TAX INVOICE",
      `Number : ${inv.number}`, "Date : 23/12/2026", `Reference : ${inv.po}`, `Customer Code : ${TAG}-C`, "Customer Name : TM Test Shop",
      "Line   Item              Description                Quantity     Unit    Price      Discount       VAT             Total",
      ...inv.rows.map(([code, d, u, q, p], i) => `   ${i + 1}    ${TAG}${code}    ${d}        ${q}     ${u}      ${p}       0.00        0.00      ${totals[i]}`),
      "Received in Good Order", `Sub Total   USD ${sum}`, "Discount   USD 0.00", "VAT Total   USD 0.00", `Total       USD ${sum}`,
    ];
    const page = doc.addPage([842, 595]);
    lines.forEach((l, i) => page.drawText(l, { x: 20, y: 570 - i * 14, size: 7, font }));
  }
  return Buffer.from(await doc.save());
}

describe.skipIf(!RUN)("M63 SAP catalogue", () => {
  const ids = { admin: "", customer: "", order: "", list: "" };
  const product: Record<string, string> = {};
  const code = (c: string) => `${TAG}${c}`;

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.list = (await prisma.priceList.create({ data: { code: `${TAG}-USD`, name: TAG, currencyCode: "USD" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `TM ${TAG}`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD", priceListId: ids.list }, select: { id: true } })).id;
    // F: wrong unit and an old price; B: the box the order wrongly points at; O: per kg, printed EA; P: follows F today.
    for (const [c, itemName, unit] of [["F", "Apples Fuji 1.5Kg", "KG"], ["B", "Apples Fuji Mk4 18Kg Box", "BOX"], ["O", "Red Onion Per Kg", "KG"], ["P", "Pears Packman 1.5Kg", "PKT"]] as const) {
      product[c] = (await prisma.product.create({ data: { sapItemCode: code(c), itemName, unitOfMeasure: unit }, select: { id: true } })).id;
    }
    const from = new Date("2026-12-01T00:00:00Z");
    for (const c of ["F", "P"]) await prisma.priceListEntry.create({ data: { priceListId: ids.list, productId: product[c], sapItemCodeSnapshot: code(c), unitPrice: "2.50", validFrom: from } });
    await prisma.priceLink.create({ data: { priceListId: ids.list, productId: product.P!, leaderProductId: product.F!, createdById: ids.admin } });
    ids.order = (await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerPoReference: `${TAG}-PO`, customerId: ids.customer, createdById: ids.admin, source: "MANUAL", status: "READY_TO_INVOICE", sentToInvoicingAt: new Date(), currency: "USD",
        lines: { create: [
          { lineNumber: 1, originalProductDescription: "APPLES FUJI 1.5KG", productId: product.B, sapItemCodeSnapshot: code("B"), requestedQuantity: "80", requestedUnitCode: "BOX", customerUnitPrice: "2.75", unitCost: "30", unitCostSource: "BUYING_COST" },
          { lineNumber: 2, originalProductDescription: "ONION RED P/KG", productId: product.O, sapItemCodeSnapshot: code("O"), requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "1.50" },
          { lineNumber: 3, originalProductDescription: "PEARS 1.5KG", productId: product.P, sapItemCodeSnapshot: code("P"), requestedQuantity: "5", requestedUnitCode: "PKT", customerUnitPrice: "3.20" },
        ] },
      },
      select: { id: true },
    })).id;
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const invs = await prisma.sapInvoice.findMany({ where: { customerSapCode: `${TAG}-C` }, select: { id: true, importBatchId: true } });
    const products = await prisma.product.findMany({ where: { sapItemCode: { startsWith: TAG } }, select: { id: true } });
    const pid = { in: products.map((p) => p.id) };
    await prisma.auditEvent.deleteMany({ where: { actorId: ids.admin } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: invs.map((i) => i.importBatchId) } } });
    await prisma.invoiceDocument.deleteMany({ where: { uploadedById: ids.admin } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: ids.order } });
    await prisma.orderLine.deleteMany({ where: { orderId: ids.order } });
    await prisma.customerOrder.deleteMany({ where: { id: ids.order } });
    await prisma.productAlias.deleteMany({ where: { productId: pid } });
    await prisma.priceLink.deleteMany({ where: { priceListId: ids.list } });
    await prisma.priceListEntry.deleteMany({ where: { priceListId: ids.list } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.priceList.deleteMany({ where: { id: ids.list } });
    await prisma.product.deleteMany({ where: { id: pid } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  it("corrects products, prices and the order from the invoice, then finds nothing left to do", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { uploadInvoiceDocument, verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const { buildBatchRows } = await import("@/lib/invoice-documents/batch");
    const { confirmComparison } = await import("@/lib/invoice-first/compare");
    const { loadOrderComparison } = await import("@/lib/invoice-differences/service");
    const { buildCatalogue } = await import("@/lib/sap-catalogue/core");
    const s = await import("@/lib/sap-catalogue/service");
    const admin = { id: ids.admin, role: "ADMINISTRATOR" };

    const file = await sapPdf([{ number: `HRE${NUM}`, po: `${TAG}-PO`, rows: [["F", "Apples Fuji 1.5Kg", "PKT", "80.00", "2.75"], ["O", "Red Onion Per Kg", "EA", "10.00", "1.60"], ["P", "Pears Packman 1.5Kg Pkt", "PKT", "5.00", "3.20"]] }]);
    const u = await uploadInvoiceDocument({ buffer: file, name: "i.pdf" }, admin, null);
    if (!u.ok) throw new Error(u.message);
    const [row] = await buildBatchRows(await prisma.invoiceDocument.findMany({ where: { id: { in: u.ids } }, select: { id: true, status: true, extraction: true, originalFileName: true } }));
    expect(await verifyInvoiceDocument(row!.id, { reading: row!.reading, orderId: ids.order, acknowledgeMismatches: false, note: null }, admin)).toMatchObject({ ok: true });

    // Red Onion is ordered in KG and printed EA: not a difference. The wrong apple line blocks the comparison.
    expect((await loadOrderComparison(ids.order))!.lines.map((l) => l.status)).toEqual(["UNEXPLAINED", "FULLY_INVOICED", "FULLY_INVOICED"]);
    expect(await confirmComparison(ids.order, admin)).toMatchObject({ ok: false });

    const cat = buildCatalogue((await s.loadInvoiceEvidence()).filter((e) => e.code.startsWith(TAG)));
    expect(cat.products.map((p) => [p.code, p.unit])).toEqual([[code("F"), "PKT"], [code("O"), "KG"], [code("P"), "PKT"]]);
    const before = await prisma.auditEvent.count({ where: { actorId: ids.admin } });
    const ctx = await s.loadOrderContext(cat);
    const products = await s.planProducts(cat);
    const prices = await s.planPrices(cat, `${TAG}-USD`);
    const orders = (await s.planOrders(cat, ctx)).filter((o) => o.id === ids.order);
    expect(products.map((p) => [p.product.code, p.name, p.unit])).toEqual([[code("F"), null, "PKT"], [code("P"), "Pears Packman 1.5Kg Pkt", null]]);
    expect(prices.changes.map((c) => [c.row.code, c.old, c.unlinkFrom])).toEqual([[code("F"), "2.5", null], [code("O"), null, null], [code("P"), "2.5", "Apples Fuji 1.5Kg"]]);
    expect(orders[0]!.ask).toEqual([]);
    expect(await prisma.auditEvent.count({ where: { actorId: ids.admin } })).toBe(before); // planning alone writes nothing

    await s.applyProducts(products, ids.admin);
    expect(await s.applyPrices(prices, ids.admin)).toEqual({ done: 3, failed: [] });
    expect(await s.applyOrders(orders, cat, await s.loadOrderContext(cat), ids.admin)).toEqual({ orders: 1, lines: 2, matched: 1, failed: [] });

    const entries = await prisma.priceListEntry.findMany({ where: { priceListId: ids.list, productId: product.F }, orderBy: { validFrom: "asc" } });
    expect(entries.map((e) => [e.unitPrice.toFixed(2), e.validTo !== null])).toEqual([["2.50", true], ["2.75", false]]); // the old price stays on record
    const now = await prisma.priceListEntry.findFirstOrThrow({ where: { priceListId: ids.list, productId: product.P, validTo: null } });
    expect(now.unitPrice.toFixed(2)).toBe("3.20");
    const lines = await prisma.orderLine.findMany({ where: { orderId: ids.order }, orderBy: { lineNumber: "asc" } });
    expect(lines.map((l) => [l.productId, l.requestedUnitCode, l.approvedUnitPrice?.toFixed(2) ?? null, l.customerUnitPrice?.toFixed(2), l.originalProductDescription, l.unitCost])).toEqual([
      [product.F, "PKT", null, "2.75", "APPLES FUJI 1.5KG", null],
      [product.O, "KG", "1.60", "1.50", "ONION RED P/KG", null],
      [product.P, "PKT", null, "3.20", "PEARS 1.5KG", null],
    ]);
    expect((await prisma.productAlias.findFirstOrThrow({ where: { customerId: ids.customer } })).productId).toBe(product.F);

    expect(await confirmComparison(ids.order, admin)).toMatchObject({ ok: true, lostSaleLines: 0 });
    expect(await s.planProducts(cat)).toEqual([]);
    expect((await s.planPrices(cat, `${TAG}-USD`)).changes).toEqual([]);
    expect((await s.planOrders(cat, ctx)).find((o) => o.id === ids.order)!.fixes).toEqual([]);
  });

  it("M64: prices resolve with no customer or no assigned list only while there is one active list", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { resolveCustomerPriceListPrices } = await import("@/lib/order-price-resolution");
    const others = await prisma.priceList.findMany({ where: { status: "ACTIVE", isDemo: false, currencyCode: "USD", id: { not: ids.list } }, select: { id: true } });
    const only = { id: { in: others.map((l) => l.id) } };
    const loose = await prisma.customer.create({ data: { name: `${TAG} no list` }, select: { id: true } });
    const price = async (customerId: string | null) => (await resolveCustomerPriceListPrices(prisma, customerId, [product.F!])).priceByProductId.get(product.F!) ?? null;
    try {
      await prisma.priceList.updateMany({ where: only, data: { status: "INACTIVE" } });
      expect([await price(null), await price(loose.id), await price(ids.customer)]).toEqual(["2.75", "2.75", "2.75"]);
      const second = await prisma.priceList.create({ data: { code: `${TAG}-2`, name: "second", currencyCode: "USD" }, select: { id: true } });
      expect([await price(null), await price(loose.id), await price(ids.customer)]).toEqual([null, null, "2.75"]); // two lists: nothing is chosen for them
      await prisma.priceList.delete({ where: { id: second.id } });
    } finally {
      await prisma.priceList.updateMany({ where: only, data: { status: "ACTIVE" } });
      await prisma.customer.delete({ where: { id: loose.id } });
    }
  });
});
