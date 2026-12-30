import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 82 on the database: linking by PO number whichever arrives first, and one order per customer PO. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M82T${Date.now().toString(36).toUpperCase()}`;
const N = String(Date.now()).slice(-7);

describe.skipIf(!RUN)("M82 PO number links", () => {
  const ids = { admin: "", shop: "", twin: "", product: "", batch: "" };
  let n = 0;
  const actor = () => ({ id: ids.admin, role: "ADMINISTRATOR" as const });

  async function makeInvoice(reference: string | null, customerId = ids.shop) {
    const { prisma } = await import("@/lib/prisma");
    n += 1;
    return prisma.sapInvoice.create({
      data: { importBatchId: ids.batch, sapDocNum: `${TAG}-${n}`, source: "DOCUMENT_UPLOAD", customerSapCode: `${TAG}-S`, customerName: "TM Test", matchedCustomerId: customerId, currencyCode: "USD", sapOrderReference: reference, rawSourceData: {}, lines: { create: [{ lineNumber: 1, sapItemCode: `${TAG}P`, sapItemDescription: "Broccoli Pnt 300G", quantityInvoiced: "8", unitOfMeasure: "PNT", unitPrice: "1.35", rawSourceData: {} }] } },
      select: { id: true, sapDocNum: true },
    });
  }
  async function order(po: string, customerId = ids.shop) {
    const { createOrder } = await import("@/lib/orders");
    return createOrder({ customerId, customerPoReference: po, source: "MANUAL", salespersonId: ids.admin, orderDate: "2026-12-29", requestedDeliveryDate: "2026-12-30", deliveryAddress: "x", currency: "USD", lines: [{ originalProductDescription: "BROCCOLLI 300G pnt", productId: ids.product, sapItemCodeSnapshot: `${TAG}P`, requestedQuantity: "10", requestedUnitCode: "PNT", customerUnitPrice: "1.35" }] } as unknown as Parameters<typeof createOrder>[0], ids.admin);
  }
  const mustOrder = async (po: string, c?: string) => { const r = await order(po, c); if (!r.ok) throw new Error(r.message); return r.id; };
  const orderOf = async (invoiceId: string) => { const { prisma } = await import("@/lib/prisma"); return prisma.sapInvoice.findUniqueOrThrow({ where: { id: invoiceId }, select: { assignedOrderId: true, matchedOrderId: true, lines: { select: { matchStatus: true } } } }); };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.admin = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.shop = (await prisma.customer.create({ data: { name: `TM ${TAG}`, sapCustomerCode: `${TAG}-S`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.twin = (await prisma.customer.create({ data: { name: `TM twin ${TAG}`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}P`, itemName: "Broccoli Pnt 300G", unitOfMeasure: "PNT" }, select: { id: true } })).id;
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.admin, columnMapping: {}, totalRows: 0, importedInvoiceCount: 0, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const orders = (await prisma.customerOrder.findMany({ where: { customerId: { in: [ids.shop, ids.twin] } }, select: { id: true } })).map((o) => o.id);
    const inv = (await prisma.sapInvoice.findMany({ where: { importBatchId: ids.batch }, select: { id: true } })).map((i) => i.id);
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: inv } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: inv } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.lostSaleRecord.deleteMany({ where: { unfulfilledDemand: { orderId: { in: orders } } } });
    await prisma.unfulfilledDemand.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orders } } });
    await prisma.auditEvent.deleteMany({ where: { actorId: ids.admin } });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.customer.deleteMany({ where: { id: { in: [ids.shop, ids.twin] } } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  it("an invoice verified before its order is linked and matched when the order arrives", async () => {
    const { linkInvoicesOfOrder } = await import("@/lib/invoice-reconciliation/po-link");
    const inv = await makeInvoice(`order no 1${N}`);
    const id = await mustOrder(`PO-1${N}`);
    await linkInvoicesOfOrder(id, ids.admin);
    expect(await orderOf(inv.id)).toMatchObject({ assignedOrderId: id, matchedOrderId: id, lines: [{ matchStatus: "AUTO_MATCHED" }] });
  });

  it("refuses a second order with the same PO for the customer, not for another customer or after cancelling", async () => {
    const { prisma } = await import("@/lib/prisma");
    const id = await mustOrder(`2${N}`);
    expect(await order(`PO 2${N}`)).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/already on ORD-/) });
    expect(await order(`2${N}`, ids.twin)).toMatchObject({ ok: true });
    await prisma.customerOrder.update({ where: { id }, data: { status: "CANCELLED" } });
    expect(await order(`2${N}`)).toMatchObject({ ok: true });
  });

  it("two people saving the same PO at once: one order", async () => {
    const r = await Promise.all([order(`3${N}`), order(`3${N}`), order(`3${N}`)]);
    expect(r.filter((x) => x.ok)).toHaveLength(1);
  });

  it("correcting the PO links the invoice, and cannot take a PO another order has", async () => {
    const { updateOrderHeader } = await import("@/lib/order-editing");
    const { linkInvoicesOfOrder } = await import("@/lib/invoice-reconciliation/po-link");
    const inv = await makeInvoice(`4${N}`);
    const id = await mustOrder(`5${N}`);
    await mustOrder(`6${N}`);
    expect(await updateOrderHeader(id, { customerPoReference: `6${N}` }, ids.admin)).toMatchObject({ ok: false, status: 409 });
    expect(await updateOrderHeader(id, { customerPoReference: `4${N}` }, ids.admin)).toMatchObject({ ok: true });
    await linkInvoicesOfOrder(id, ids.admin);
    expect((await orderOf(inv.id)).assignedOrderId).toBe(id);
  });

  it("says why the others are left, and never links on a word, another customer, or against a person's decision", async () => {
    const { linkWaitingInvoices } = await import("@/lib/invoice-reconciliation/po-link");
    const { setInvoiceOrder } = await import("@/lib/invoice-reconciliation/manual-actions");
    const word = await makeInvoice("ALLOCATION");
    await mustOrder("ALLOCATION");
    const blank = await makeInvoice(null);
    const nobody = await makeInvoice(`7${N}`);
    const wrongShop = await makeInvoice(`8${N}`);
    await mustOrder(`8${N}`, ids.twin);
    const taken = await makeInvoice(`9${N}`);
    const its = await mustOrder(`9${N}`);
    expect(await setInvoiceOrder(taken.id, its, "belongs here", actor())).toMatchObject({ ok: true });
    expect(await setInvoiceOrder(taken.id, null, "not this one", actor())).toMatchObject({ ok: true });

    const r = await linkWaitingInvoices(ids.admin);
    const why = (i: { sapDocNum: string }) => r.left.find((l) => l.invoice === i.sapDocNum)?.why;
    expect(why(word)).toMatch(/not a PO number/);
    expect(why(blank)).toMatch(/No PO number is printed/);
    expect(why(nobody)).toMatch(/No order has PO/);
    expect(why(wrongShop)).toMatch(/another customer.*Change customer/);
    expect(why(taken)).toMatch(/taken off/);
    for (const i of [word, blank, nobody, wrongShop, taken]) expect((await orderOf(i.id)).assignedOrderId).toBeNull();
  });
});
