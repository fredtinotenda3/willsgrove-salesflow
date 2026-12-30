import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 84 on the database: the same PO number compares the order with its invoice. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M84T${Date.now().toString(36).toUpperCase()}`;
const N = String(Date.now()).slice(-7);

describe.skipIf(!RUN)("M84 compare by PO number", () => {
  const ids = { admin: "", seller: "", shop: "", batch: "" };
  const product: Record<string, string> = {};
  const CAT = { A: ["Quincex Pnt 300G", "PNT"], C: ["Loquatex 8 X 1.5Kg - Econo", "BOX"], P: ["Loquatex Econo (1.5Kg Pack)", "PKT"], X: ["Medlarex Per Kg", "KG"], G: ["Jujubex 200G Pnt", "PNT"] } as const;
  let n = 0;
  type Row = [code: keyof typeof CAT, qty: string, unit: string, price: string];

  async function invoice(po: string, rows: Row[], orderId: string | null = null) {
    const { prisma } = await import("@/lib/prisma");
    n += 1;
    return prisma.sapInvoice.create({
      data: { importBatchId: ids.batch, sapDocNum: `${TAG}-${n}`, source: "DOCUMENT_UPLOAD", customerSapCode: `${TAG}-S`, customerName: "TM Test", matchedCustomerId: ids.shop, currencyCode: "USD", sapOrderReference: po, assignedOrderId: orderId, rawSourceData: {}, lines: { create: rows.map(([c, q, u, p], i) => ({ lineNumber: i + 1, sapItemCode: `${TAG}${c}`, sapItemDescription: CAT[c][0], quantityInvoiced: q, unitOfMeasure: u, unitPrice: p, rawSourceData: {} })) } },
      select: { id: true },
    });
  }
  async function order(po: string, lines: { w: string; c: keyof typeof CAT; q: string; u: string; p: string }[]) {
    const { createOrder } = await import("@/lib/orders");
    const r = await createOrder({ customerId: ids.shop, customerPoReference: po, source: "MANUAL", salespersonId: ids.admin, orderDate: "2026-12-29", requestedDeliveryDate: "2026-12-30", deliveryAddress: "x", currency: "USD", lines: lines.map((l) => ({ originalProductDescription: l.w, productId: product[l.c], sapItemCodeSnapshot: `${TAG}${l.c}`, requestedQuantity: l.q, requestedUnitCode: l.u, customerUnitPrice: l.p })) } as unknown as Parameters<typeof createOrder>[0], ids.admin);
    if (!r.ok) throw new Error(r.message);
    return r.id;
  }
  const read = async (id: string) => { const { prisma } = await import("@/lib/prisma"); return prisma.customerOrder.findUniqueOrThrow({ where: { id }, select: { comparedAt: true, status: true, lines: { orderBy: { lineNumber: "asc" }, select: { sapItemCodeSnapshot: true, requestedUnitCode: true, requestedQuantity: true, customerUnitPrice: true } }, unfulfilledDemands: { select: { unavailableQuantity: true, status: true } } } }); };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.admin = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.seller = (await prisma.user.create({ data: { name: `${TAG} s`, email: `${TAG.toLowerCase()}s@example.test`, passwordHash: "x", role: "SALESPERSON" }, select: { id: true } })).id;
    ids.shop = (await prisma.customer.create({ data: { name: `TM ${TAG}`, sapCustomerCode: `${TAG}-S`, currencyCode: "USD" }, select: { id: true } })).id;
    for (const [c, [itemName, unitOfMeasure]] of Object.entries(CAT)) product[c] = (await prisma.product.create({ data: { sapItemCode: `${TAG}${c}`, itemName, unitOfMeasure }, select: { id: true } })).id;
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.admin, columnMapping: {}, totalRows: 0, importedInvoiceCount: 0, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const orders = (await prisma.customerOrder.findMany({ where: { customerId: ids.shop }, select: { id: true } })).map((o) => o.id);
    const users = [ids.admin, ids.seller];
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoice: { importBatchId: ids.batch } } });
    await prisma.sapInvoice.deleteMany({ where: { importBatchId: ids.batch } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.lostSaleRecord.deleteMany({ where: { unfulfilledDemand: { orderId: { in: orders } } } });
    await prisma.unfulfilledDemand.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orders } } });
    await prisma.productAlias.deleteMany({ where: { productId: { in: Object.values(product) } } });
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: users } } });
    await prisma.product.deleteMany({ where: { id: { in: Object.values(product) } } });
    await prisma.customer.deleteMany({ where: { id: ids.shop } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  });

  it("compares by itself when the order arrives: corrects the wrong product, records lost sales, lists what was not ordered", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { linkInvoicesOfOrder } = await import("@/lib/invoice-reconciliation/po-link");
    const { loadOrderComparison } = await import("@/lib/invoice-differences/service");
    const inv = await invoice(`order no 1${N}`, [["A", "8", "PNT", "1.35"], ["P", "32", "PKT", "2.70"], ["G", "3", "PNT", "1.00"]]);
    const id = await order(`1${N}`, [{ w: "QUINCEX 300G PNT", c: "A", q: "10", u: "PNT", p: "1.35" }, { w: "LOQUATEX 1.5KG", c: "C", q: "32", u: "BOX", p: "2.70" }, { w: "MEDLAREX P/KG", c: "X", q: "5", u: "KG", p: "1.00" }]);
    await linkInvoicesOfOrder(id, ids.seller); // the person entering the order need not be allowed to verify invoices
    const o = await read(id);
    expect(o.comparedAt).not.toBeNull();
    expect(o.status).toBe("READY_TO_INVOICE");
    expect(o.lines[1]).toMatchObject({ sapItemCodeSnapshot: `${TAG}P`, requestedUnitCode: "PKT" });
    expect([o.lines[1]!.requestedQuantity.toString(), o.lines[1]!.customerUnitPrice!.toString()]).toEqual(["32", "2.7"]);
    expect(o.unfulfilledDemands.map((d) => Number(d.unavailableQuantity)).sort()).toEqual([2, 5]);
    const c = (await loadOrderComparison(id))!;
    expect(c.extras).toEqual([]);
    expect(c.notOrdered.map((x) => x.sapItemCode)).toEqual([`${TAG}G`]);
    expect((await prisma.sapInvoice.findUniqueOrThrow({ where: { id: inv.id }, select: { assignedOrderId: true } })).assignedOrderId).toBe(id);
  });

  it("a second invoice with the same PO: compared again with both", async () => {
    const { compareByPo, compareAfterInvoice } = await import("@/lib/invoice-first/compare-by-po");
    const id = await order(`2${N}`, [{ w: "QUINCEX 300G PNT", c: "A", q: "10", u: "PNT", p: "1.35" }]);
    await invoice(`2${N}`, [["A", "6", "PNT", "1.35"]], id);
    expect(await compareByPo(id, { id: ids.admin })).toMatchObject({ state: "COMPARED", lostSaleLines: 1 });
    const second = await invoice(`PO 2${N}`, [["A", "4", "PNT", "1.35"]], id);
    expect(await compareAfterInvoice(id, second.id, { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ state: "COMPARED", lostSaleLines: 0 });
    expect((await read(id)).unfulfilledDemands).toEqual([]);
  });

  it("an addition answers for its PO only while no order has that PO itself", async () => {
    const { findOrderByPo } = await import("@/lib/invoice-documents/po-search");
    const { prisma } = await import("@/lib/prisma");
    const line = [{ w: "QUINCEX 300G PNT", c: "A" as const, q: "10", u: "PNT", p: "1.35" }];
    const addition = await order(`8${N} ADDITION`, line);
    expect(await findOrderByPo(prisma, ids.shop, `8${N}`)).toMatchObject({ kind: "one", order: { id: addition } });
    const itself = await order(`8${N}`, line);
    expect(await findOrderByPo(prisma, ids.shop, `8${N}`)).toMatchObject({ kind: "one", order: { id: itself } });
    // M85: the PO itself is compared, so the next invoice with that number is the addition's.
    await prisma.customerOrder.update({ where: { id: itself }, data: { comparedAt: new Date() } });
    expect(await findOrderByPo(prisma, ids.shop, `8${N}`)).toMatchObject({ kind: "one", order: { id: addition } });
  });

  it("more than ordered is recorded, not stopped", async () => {
    const { compareByPo } = await import("@/lib/invoice-first/compare-by-po");
    const id = await order(`3${N}`, [{ w: "QUINCEX 300G PNT", c: "A", q: "10", u: "PNT", p: "1.35" }]);
    await invoice(`3${N}`, [["A", "12", "PNT", "1.35"]], id);
    expect(await compareByPo(id, { id: ids.admin })).toMatchObject({ state: "COMPARED", lostSaleLines: 0 });
  });

  it("stays open when a figure would be false, and does nothing without the same PO", async () => {
    const { compareByPo } = await import("@/lib/invoice-first/compare-by-po");
    const unit = await order(`4${N}`, [{ w: "MEDLAREX", c: "X", q: "10", u: "PNT", p: "1.00" }]);
    await invoice(`4${N}`, [["X", "3", "KG", "1.00"]], unit);
    expect(await compareByPo(unit, { id: ids.admin })).toMatchObject({ state: "OPEN", why: expect.stringMatching(/invoiced in KG/) });
    const none = await order(`5${N}`, [{ w: "QUINCEX 300G PNT", c: "A", q: "10", u: "PNT", p: "1.35" }]);
    await invoice(`5${N}`, [["G", "3", "PNT", "1.00"]], none);
    expect(await compareByPo(none, { id: ids.admin })).toMatchObject({ state: "OPEN", why: expect.stringMatching(/nothing on the invoice/) });
    const other = await order(`6${N}`, [{ w: "QUINCEX 300G PNT", c: "A", q: "10", u: "PNT", p: "1.35" }]);
    await invoice("ALLOCATION", [["A", "10", "PNT", "1.35"]], other);
    expect(await compareByPo(other, { id: ids.admin })).toMatchObject({ state: "SKIPPED" });
    for (const id of [unit, none, other]) expect((await read(id)).comparedAt).toBeNull();
  });

  it("the button compares every order that holds an invoice with its own PO", async () => {
    const { linkAndCompare } = await import("@/lib/invoice-reconciliation/po-link");
    const id = await order(`7${N}`, [{ w: "QUINCEX 300G PNT", c: "A", q: "10", u: "PNT", p: "1.35" }]);
    await invoice(`7${N}`, [["A", "10", "PNT", "1.35"]]);
    const r = await linkAndCompare(ids.admin);
    expect(r.compared.length).toBeGreaterThanOrEqual(1);
    expect((await read(id)).comparedAt).not.toBeNull();
  });
});
