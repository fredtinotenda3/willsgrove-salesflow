import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 85 on the database: an order made from an invoice that never had one. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M85T${Date.now().toString(36).toUpperCase()}`;
const N = String(Date.now()).slice(-7);

describe.skipIf(!RUN)("M85 order from an invoice", () => {
  const ids = { admin: "", seller: "", batch: "", product: "" };
  const customers: string[] = [];
  let n = 0;
  const admin = () => ({ id: ids.admin, role: "ADMINISTRATOR" });

  async function shop() {
    const { prisma } = await import("@/lib/prisma");
    const id = (await prisma.customer.create({ data: { name: `TM ${TAG} ${customers.length}`, sapCustomerCode: `${TAG}-${customers.length}`, currencyCode: "USD", locations: { create: { label: "Shop", addressLine1: "1 Test Road", city: "Karoi", isDefault: true } } }, select: { id: true } })).id;
    customers.push(id);
    return id;
  }
  async function invoice(customerId: string, po: string | null) {
    const { prisma } = await import("@/lib/prisma");
    n += 1;
    // The same item twice, once sold as EA "Per Kg", and one item that is not a product in SalesFlow.
    const rows = [[`${TAG}P`, "Quincex Per Kg", "8", "EA", "1.50"], [`${TAG}P`, "Quincex Per Kg", "2", "EA", "1.50"], [`${TAG}Z`, "Unknownex Pnt", "4", "PNT", "1.00"]] as const;
    return prisma.sapInvoice.create({
      data: { importBatchId: ids.batch, sapDocNum: `${TAG}-${n}`, source: "DOCUMENT_UPLOAD", customerName: "TM Test", matchedCustomerId: customerId, currencyCode: "USD", invoiceDate: new Date("2026-12-29T00:00:00Z"), sapOrderReference: po, rawSourceData: {}, lines: { create: rows.map(([c, d, q, u, p], i) => ({ lineNumber: i + 1, sapItemCode: c, sapItemDescription: d, quantityInvoiced: q, unitOfMeasure: u, unitPrice: p, rawSourceData: {} })) } },
      select: { id: true, sapDocNum: true },
    });
  }
  async function order(customerId: string, po: string) {
    const { createOrder } = await import("@/lib/orders");
    return createOrder({ customerId, customerPoReference: po, source: "MANUAL", salespersonId: ids.admin, orderDate: "2026-12-29", requestedDeliveryDate: "2026-12-30", deliveryAddress: "x", currency: "USD", lines: [{ originalProductDescription: "QUINCEX P/KG", productId: ids.product, sapItemCodeSnapshot: `${TAG}P`, requestedQuantity: "20", requestedUnitCode: "KG", customerUnitPrice: "1.50" }] } as unknown as Parameters<typeof createOrder>[0], ids.admin);
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    for (const [k, role] of [["admin", "ADMINISTRATOR"], ["seller", "SALESPERSON"]] as const) ids[k] = (await prisma.user.create({ data: { name: `${TAG} ${k}`, email: `${TAG.toLowerCase()}${k}@example.test`, passwordHash: "x", role }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}P`, itemName: "Quincex Per Kg", unitOfMeasure: "KG" }, select: { id: true } })).id;
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.admin, columnMapping: {}, totalRows: 0, importedInvoiceCount: 0, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const orders = (await prisma.customerOrder.findMany({ where: { customerId: { in: customers } }, select: { id: true } })).map((o) => o.id);
    const users = [ids.admin, ids.seller];
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoice: { importBatchId: ids.batch } } });
    await prisma.sapInvoice.deleteMany({ where: { importBatchId: ids.batch } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.lostSaleRecord.deleteMany({ where: { unfulfilledDemand: { orderId: { in: orders } } } });
    await prisma.unfulfilledDemand.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.dispatchRecord.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orders } } });
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: users } } });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.customerLocation.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.customer.deleteMany({ where: { id: { in: customers } } });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  });

  it("an allocation: one click, compared, ready to dispatch, no lost sale, one order however often it is pressed", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { createOrderFromInvoice, offerOrderFromInvoice } = await import("@/lib/invoice-first/order-from-invoice");
    const { ORDER_STEP_WHERE } = await import("@/lib/order-stage-where");
    const inv = await invoice(await shop(), "ALLOCATION");
    expect(await offerOrderFromInvoice(inv.id)).toMatchObject({ state: "OFFER", needsReason: false, waiting: [] });
    expect(await createOrderFromInvoice(inv.id, null, { id: ids.seller, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
    const tries = await Promise.all([1, 2, 3].map(() => createOrderFromInvoice(inv.id, null, admin())));
    const made = tries.filter((t) => t.ok);
    expect(made).toHaveLength(1);
    const id = (made[0] as { orderId: string }).orderId;
    const o = await prisma.customerOrder.findUniqueOrThrow({ where: { id }, include: { lines: { orderBy: { lineNumber: "asc" }, include: { matchedSapInvoiceLines: true } }, unfulfilledDemands: true } });
    expect(o).toMatchObject({ source: "SAP_INVOICE", status: "READY_TO_INVOICE", customerPoReference: "ALLOCATION", deliveryAddress: "1 Test Road, Karoi", unfulfilledDemands: [] });
    expect(o.comparedAt).not.toBeNull();
    expect(o.lines.map((l) => [l.requestedQuantity.toString(), l.requestedUnitCode, l.customerUnitPrice?.toString(), l.productId !== null, l.matchedSapInvoiceLines.length])).toEqual([["8", "KG", "1.5", true, 1], ["2", "KG", "1.5", true, 1], ["4", "PNT", "1", false, 1]]);
    expect(await prisma.customerOrder.count({ where: { AND: [{ id }, ORDER_STEP_WHERE.READY_TO_DISPATCH] } })).toBe(1);
  });

  it("is left out of what customers ordered", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { createOrderFromInvoice } = await import("@/lib/invoice-first/order-from-invoice");
    const { getOrderVsInvoiceTrend } = await import("@/lib/reporting/order-vs-invoice");
    const customerId = await shop();
    const made = await createOrderFromInvoice((await invoice(customerId, "ALLOCATION")).id, null, admin());
    expect(made.ok).toBe(true);
    const day = "2026-12-29"; // M91: the order stands on its order date, which is the invoice's date here
    const f = { dateFrom: day, dateTo: day, period: "day", currency: "USD", customerId } as unknown as Parameters<typeof getOrderVsInvoiceTrend>[0];
    expect(JSON.stringify(await getOrderVsInvoiceTrend(f))).not.toContain("19");
    await prisma.customerOrder.update({ where: { id: (made as { orderId: string }).orderId }, data: { source: "MANUAL" } });
    expect(JSON.stringify(await getOrderVsInvoiceTrend(f))).toContain("19"); // 10 kg at 1.50 + 4 at 1.00: the same order counts when it is real
  });

  it("asks why when the invoice has a PO or an order is waiting; blocked when the order is here or under another customer", async () => {
    const { createOrderFromInvoice, offerOrderFromInvoice } = await import("@/lib/invoice-first/order-from-invoice");
    const a = await shop();
    const b = await shop();
    const po = await invoice(a, `1${N}`);
    expect(await offerOrderFromInvoice(po.id)).toMatchObject({ state: "OFFER", needsReason: true, notice: expect.stringMatching(/No order has PO/) });
    expect(await createOrderFromInvoice(po.id, "short", admin())).toMatchObject({ ok: false, status: 400 });
    expect((await order(a, `2${N}`)).ok).toBe(true);
    const blank = await invoice(a, null);
    expect(await offerOrderFromInvoice(blank.id)).toMatchObject({ state: "OFFER", needsReason: true, waiting: [{ label: expect.stringContaining(`2${N}`) }] });
    expect(await createOrderFromInvoice((await invoice(a, `2${N}`)).id, "a long enough reason", admin())).toMatchObject({ ok: false, status: 409 });
    const elsewhere = await invoice(b, `2${N}`);
    expect(await offerOrderFromInvoice(elsewhere.id)).toMatchObject({ state: "BLOCKED", why: expect.stringMatching(/another customer/) });
    expect(await createOrderFromInvoice(elsewhere.id, "a long enough reason", admin())).toMatchObject({ ok: false, status: 409 });
  });

  it("the customer's own order replaces the copy, and its lost sales are counted", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { createOrderFromInvoice } = await import("@/lib/invoice-first/order-from-invoice");
    const { linkInvoicesOfOrder } = await import("@/lib/invoice-reconciliation/po-link");
    const customerId = await shop();
    const inv = await invoice(customerId, `3${N}`);
    const copy = await createOrderFromInvoice(inv.id, "Order sheet not at the office yet", admin());
    if (!copy.ok) throw new Error(copy.message);
    const followUp = await order(customerId, `3${N} ADDITION`);
    if (!followUp.ok) throw new Error(followUp.message);
    await linkInvoicesOfOrder(followUp.id, ids.seller);
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: copy.orderId }, select: { status: true } })).status).toBe("READY_TO_INVOICE"); // an addition does not replace it
    const real = await order(customerId, `3${N}`);
    if (!real.ok) throw new Error(real.message);
    await linkInvoicesOfOrder(real.id, ids.seller);
    expect(await prisma.customerOrder.findUniqueOrThrow({ where: { id: copy.orderId }, select: { status: true, comparedAt: true } })).toEqual({ status: "CANCELLED", comparedAt: null });
    expect((await prisma.sapInvoice.findUniqueOrThrow({ where: { id: inv.id }, select: { assignedOrderId: true } })).assignedOrderId).toBe(real.id);
    const o = await prisma.customerOrder.findUniqueOrThrow({ where: { id: real.id }, select: { comparedAt: true, unfulfilledDemands: { select: { unavailableQuantity: true } } } });
    expect(o.comparedAt).not.toBeNull();
    expect(o.unfulfilledDemands.map((d) => Number(d.unavailableQuantity))).toEqual([10]);
  });

  it("undo frees the invoice; once goods are on a trip neither undo nor another order with the PO is possible", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { createOrderFromInvoice, removeOrderFromInvoice } = await import("@/lib/invoice-first/order-from-invoice");
    const customerId = await shop();
    const inv = await invoice(customerId, `4${N}`);
    const make = async () => { const r = await createOrderFromInvoice(inv.id, "Phoned order, nothing written", admin()); if (!r.ok) throw new Error(r.message); return r.orderId; };
    expect(await removeOrderFromInvoice(await make(), admin())).toMatchObject({ ok: true });
    expect(await prisma.sapInvoice.findUniqueOrThrow({ where: { id: inv.id }, select: { assignedOrderId: true, matchedOrderId: true } })).toEqual({ assignedOrderId: null, matchedOrderId: null });
    const again = await make();
    await prisma.dispatchRecord.create({ data: { orderId: again, status: "DEPARTED", createdById: ids.admin } as never });
    expect(await removeOrderFromInvoice(again, admin())).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/on a trip/) });
    expect(await order(customerId, `4${N}`)).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/created from its SAP invoice/) });
    const real = await prisma.customerOrder.findFirst({ where: { customerId, source: "MANUAL" } });
    expect(real).toBeNull();
  });
});
