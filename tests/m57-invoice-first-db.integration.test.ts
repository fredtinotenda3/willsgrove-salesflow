import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InvoiceReading } from "@/lib/invoice-documents/reading";

/**
 * Milestone 57 -- the invoice-first flow on the database:
 *   send to invoicing (handover of ORDERED quantities, still editable) -> SAP invoice (found by the PO) ->
 *   comparison (reasons required, a "not available" shortfall becomes a lost sale, nothing double counted) ->
 *   dispatch basis = invoiced -> delivered without a trip (claim for rejected products, no trip).
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production). Rows are tagged and removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M57T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m57-"));
const pdf = (salt: string) => Buffer.from(`%PDF-1.4\n% ${salt}\n%%EOF\n`);

type L = [code: string, qty: string, price: string];
function reading(n: string, lines: L[]): InvoiceReading {
  const totals = lines.map(([, q, p]) => (Number(q) * Number(p)).toFixed(2));
  const sum = totals.reduce((s, t) => s + Number(t), 0).toFixed(2);
  return {
    documentType: "FISCAL_TAX_INVOICE", invoiceNumber: `${TAG}-${n}`, invoiceDate: "23/12/2026", reference: `PO-${TAG}`, vendorInvoiceNumber: null,
    customerCode: `${TAG}-C`, customerName: null, customerAddress: null, currency: "USD", subTotal: sum, discountTotal: "0.00", vatTotal: "0.00", total: sum,
    fiscalVerificationCode: `${TAG}-F${n}`, pageCount: 1, warnings: [],
    lines: lines.map(([code, q, p], i) => ({ lineNumber: i + 1, itemCode: `${TAG}${code}`, description: code, quantity: q, unit: "KG", unitPrice: p, discount: "0.00", vat: "0.00", lineTotal: totals[i]!, confidence: 1 })),
  };
}
const harareToday = () => new Date(Date.now() + 2 * 3600 * 1000).toISOString().slice(0, 10);

describe.skipIf(!RUN)("M57 invoice-first flow on the database", () => {
  const ids = { admin: "", sales: "", customer: "" };
  const products: string[] = [];
  const docIds: string[] = [];
  let orderId = "";
  const lineIds: string[] = [];
  const admin = () => ({ id: ids.admin, role: "ADMINISTRATOR" });

  async function invoice(n: string, lines: L[]) {
    const { uploadInvoiceDocument, readAndStore, verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const r = reading(n, lines);
    const u = await uploadInvoiceDocument({ buffer: pdf(`${TAG}-${n}`), name: `${n}.pdf` }, { id: ids.sales, role: "SALESPERSON" }, orderId);
    if (!u.ok) throw new Error(u.message);
    docIds.push(u.id);
    await readAndStore(u.id, pdf(n), "application/pdf", async () => ({ ok: true as const, reading: r, provider: "ANTHROPIC" as const, model: "t", ms: 1 }));
    const v = await verifyInvoiceDocument(u.id, { reading: r, orderId, acknowledgeMismatches: false, note: null }, admin());
    if (!v.ok) throw new Error(v.message);
    return v.sapInvoiceId;
  }
  const lostBuckets = async () => {
    const { getInvoicedRevenueReport } = await import("@/lib/invoiced-revenue/report");
    const today = harareToday();
    const r = await getInvoicedRevenueReport({ from: today, to: today, canSeeCosts: false });
    const count = (cat: string) => r.lost.buckets.filter((b) => b.category === cat).reduce((s, b) => s + b.lines, 0);
    return { picking: count("LOST_AT_PICKING"), invoicing: count("LOST_AT_INVOICING") };
  };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}-a@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.sales = (await prisma.user.create({ data: { name: `${TAG} sales`, email: `${TAG.toLowerCase()}-s@example.test`, passwordHash: "x", role: "SALESPERSON" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    for (const code of ["APL", "BAN", "POT"]) products.push((await prisma.product.create({ data: { sapItemCode: `${TAG}${code}`, itemName: code }, select: { id: true } })).id);
    const order = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerPoReference: null, customerId: ids.customer, createdById: ids.admin, source: "MANUAL", status: "RECEIVED", currency: "USD",
        requestedDeliveryDate: new Date("2099-01-05T00:00:00.000Z"),
        lines: { create: [
          { lineNumber: 1, originalProductDescription: "Apples", productId: products[0], requestedQuantity: "20", requestedUnitCode: "KG", customerUnitPrice: "2.00" },
          { lineNumber: 2, originalProductDescription: "Bananas", productId: products[1], requestedQuantity: "15", requestedUnitCode: "KG", customerUnitPrice: "1.00" },
          { lineNumber: 3, originalProductDescription: "Potatoes", productId: products[2], requestedQuantity: "25", requestedUnitCode: "KG", customerUnitPrice: "0.50" },
        ] },
      },
      select: { id: true, lines: { orderBy: { lineNumber: "asc" }, select: { id: true } } },
    });
    orderId = order.id;
    lineIds.push(...order.lines.map((l) => l.id));
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const invs = await prisma.sapInvoice.findMany({ where: { customerSapCode: `${TAG}-C` }, select: { id: true, importBatchId: true } });
    const claims = await prisma.invoiceClaim.findMany({ where: { orderId }, select: { id: true } });
    await prisma.invoiceClaimLine.deleteMany({ where: { claimId: { in: claims.map((c) => c.id) } } });
    await prisma.invoiceClaim.deleteMany({ where: { id: { in: claims.map((c) => c.id) } } });
    const dispatches = await prisma.dispatchRecord.findMany({ where: { orderId }, select: { id: true } });
    const deliveries = await prisma.deliveryRecord.findMany({ where: { dispatchRecordId: { in: dispatches.map((d) => d.id) } }, select: { id: true } });
    await prisma.deliveryLine.deleteMany({ where: { deliveryRecordId: { in: deliveries.map((d) => d.id) } } });
    await prisma.deliveryRecord.deleteMany({ where: { id: { in: deliveries.map((d) => d.id) } } });
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecordId: { in: dispatches.map((d) => d.id) } } });
    await prisma.dispatchRecord.deleteMany({ where: { id: { in: dispatches.map((d) => d.id) } } });
    const demands = await prisma.unfulfilledDemand.findMany({ where: { orderId }, select: { id: true } });
    await prisma.lostSaleRecord.deleteMany({ where: { unfulfilledDemandId: { in: demands.map((d) => d.id) } } });
    await prisma.unfulfilledDemand.deleteMany({ where: { orderId } });
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: [ids.admin, ids.sales] } } });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { orderId } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: invs.map((i) => i.importBatchId) } } });
    await prisma.invoiceDocument.deleteMany({ where: { id: { in: docIds } } });
    await prisma.orderHandover.deleteMany({ where: { orderId } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId } });
    await prisma.orderLine.deleteMany({ where: { orderId } });
    await prisma.customerOrder.deleteMany({ where: { id: orderId } });
    await prisma.product.deleteMany({ where: { id: { in: products } } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.sales] } } });
  });

  it("sends to invoicing only with a PO, and hands over the ORDERED quantities", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { sendToInvoicing } = await import("@/lib/invoice-first/send");
    const refused = await sendToInvoicing(orderId, { id: ids.sales }, { includeCost: false });
    expect(refused).toMatchObject({ ok: false, status: 409 });
    expect(refused.ok ? "" : refused.message).toMatch(/PO reference/);
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("RECEIVED");

    await prisma.customerOrder.update({ where: { id: orderId }, data: { customerPoReference: `PO-${TAG}` } });
    // M67: the preview shows the total; another total than the order's is refused and nothing is sent.
    const { invoicingPreview } = await import("@/lib/invoice-first/send");
    const p = await invoicingPreview(orderId);
    if (!p.ok) throw new Error(p.message);
    expect(p.preview.problems).toEqual([]);
    expect(p.preview.fileTotal).toBe(p.preview.orderTotal);
    expect(await sendToInvoicing(orderId, { id: ids.sales }, { includeCost: false, agreedTotal: "0.01" })).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/changed/) });
    const sent = await sendToInvoicing(orderId, { id: ids.sales }, { includeCost: false, agreedTotal: p.preview.fileTotal! });
    expect(sent).toMatchObject({ ok: true, alreadySent: false, handoverError: null });
    const order = await prisma.customerOrder.findUniqueOrThrow({ where: { id: orderId }, select: { status: true, sentToInvoicingAt: true, sentToInvoicingById: true, comparedAt: true } });
    expect(order).toMatchObject({ status: "READY_TO_INVOICE", sentToInvoicingById: ids.sales, comparedAt: null });
    expect(order.sentToInvoicingAt).not.toBeNull();
    const history = await prisma.orderStatusHistory.findMany({ where: { orderId }, select: { fromStatus: true, toStatus: true } });
    expect(history).toEqual([{ fromStatus: "RECEIVED", toStatus: "READY_TO_INVOICE" }]);

    expect((await prisma.orderHandover.findFirstOrThrow({ where: { orderId } })).totalAmount?.toFixed(2)).toBe(p.preview.fileTotal);
    const { buildHandoverRows } = await import("@/lib/handover/build-handover-rows");
    const rows = await buildHandoverRows(orderId);
    expect(rows.ok).toBe(true);
    if (!rows.ok) return;
    expect(rows.order).toMatchObject({ quantitiesFrom: "ORDER", pickingSessionId: null, authorizedByName: `${TAG} sales` });
    expect(rows.rows.map((r) => [r.sapItemCode, r.quantity])).toEqual([[`${TAG}APL`, "20"], [`${TAG}BAN`, "15"], [`${TAG}POT`, "25"]]);
    expect(await prisma.orderHandover.count({ where: { orderId, pickingSessionId: null } })).toBe(1);

    // A reprint changes nothing about the order and keeps the earlier handover (append-only).
    const again = await sendToInvoicing(orderId, { id: ids.sales }, { includeCost: false });
    expect(again).toMatchObject({ ok: true, alreadySent: true });
    expect(await prisma.orderHandover.count({ where: { orderId } })).toBe(2);
    expect(await prisma.orderStatusHistory.count({ where: { orderId } })).toBe(1);
  });

  it("keeps the order fully editable until an invoice exists, and lets nothing leave before the comparison", async () => {
    const { getOrderEditPolicy } = await import("@/lib/order-editing");
    const policy = await getOrderEditPolicy(orderId);
    expect(policy).toMatchObject({ editable: true, canEditHeader: true, canAddLines: true, lineMode: "full", canChangeCustomer: false });

    const { getOrderFulfilmentStatus } = await import("@/lib/fulfilment/queries");
    const f = await getOrderFulfilmentStatus(orderId);
    expect(f?.basis).toBe("AWAITING_COMPARISON");
    expect(f?.lines.map((l) => l.dispatchableQuantity)).toEqual(["0", "0", "0"]);

    const { listComparisonQueue } = await import("@/lib/invoice-first/compare");
    const q = await listComparisonQueue(false);
    expect(q.rows.find((r) => r.orderId === orderId)?.stage).toBe("WAITING_FOR_INVOICE");
  });

  it("compares with the invoice: a line left off is a difference, never 'not picked'", async () => {
    await invoice("1", [["APL", "20", "2.00"], ["BAN", "10", "1.00"]]);
    const { loadOrderComparison } = await import("@/lib/invoice-differences/service");
    const c = (await loadOrderComparison(orderId))!;
    expect(c.lines.map((l) => `${l.status}:${l.invoiceGap}`)).toEqual(["FULLY_INVOICED:0", "UNEXPLAINED:5", "UNEXPLAINED:25"]);

    const { listComparisonQueue, confirmComparison } = await import("@/lib/invoice-first/compare");
    const q = await listComparisonQueue(false);
    const row = q.rows.find((r) => r.orderId === orderId);
    expect(row).toMatchObject({ stage: "READY_TO_COMPARE", invoiceNumbers: [`${TAG}-1`], needsAttention: 2 });

    const blocked = await confirmComparison(orderId, admin());
    expect(blocked).toMatchObject({ ok: false, status: 409 });
    expect(blocked.ok ? "" : blocked.message).toMatch(/#2, #3/);

    // Editing stops once an invoice is on file: the order is now evidence.
    const { getOrderEditPolicy } = await import("@/lib/order-editing");
    expect((await getOrderEditPolicy(orderId))?.editable).toBe(false);
  });

  it("confirms only with every difference explained; only 'not available' becomes a lost sale, counted once", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { recordDifferenceReason } = await import("@/lib/invoice-differences/service");
    expect(await recordDifferenceReason(lineIds[1]!, "NOT_AVAILABLE_AT_INVOICING", "no stock", admin())).toEqual({ ok: true });
    expect(await recordDifferenceReason(lineIds[2]!, "CUSTOMER_CANCELLED", null, admin())).toEqual({ ok: true });
    const before = await lostBuckets();

    const { confirmComparison } = await import("@/lib/invoice-first/compare");
    expect(await confirmComparison(orderId, { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
    expect(await confirmComparison(orderId, admin())).toEqual({ ok: true, lostSaleLines: 1 });
    expect(await confirmComparison(orderId, admin())).toMatchObject({ ok: false, status: 409 });

    const demands = await prisma.unfulfilledDemand.findMany({
      where: { orderId },
      select: { orderLineId: true, source: true, pickingSessionId: true, invoiceDifferenceId: true, unavailableQuantity: true, foundQuantity: true, confirmedLostQuantity: true, status: true, lostSaleRecords: { select: { quantity: true, reason: true } } },
    });
    expect(demands).toHaveLength(1);
    const d = demands[0]!;
    expect(d).toMatchObject({ orderLineId: lineIds[1], source: "INVOICE_COMPARISON", pickingSessionId: null, status: "CONFIRMED_LOST" });
    expect(d.invoiceDifferenceId).not.toBeNull();
    expect([d.unavailableQuantity.toString(), d.foundQuantity.toString(), d.confirmedLostQuantity.toString()]).toEqual(["5", "10", "5"]);
    expect(d.lostSaleRecords.map((r) => [r.quantity.toString(), r.reason])).toEqual([["5", "INSUFFICIENT_QUANTITY"]]);

    // The revenue page counts the shortfall from its reason (LOST_AT_INVOICING) and not again as a picking loss.
    const after = await lostBuckets();
    expect(after).toEqual(before);
    expect(after.invoicing).toBeGreaterThanOrEqual(1);

    // A settled comparison is not reopened by changing a reason.
    expect(await recordDifferenceReason(lineIds[1]!, "CUSTOMER_REDUCED_AT_INVOICING", null, admin())).toMatchObject({ ok: false, status: 409 });

    // The database refuses a comparison shortfall without its reason link.
    await expect(
      prisma.$executeRawUnsafe(`UPDATE "UnfulfilledDemand" SET "invoiceDifferenceId" = NULL WHERE "orderId" = $1`, orderId)
    ).rejects.toThrow();
  });

  it("then dispatches by the invoiced quantity and lists the order for trips by delivery date", async () => {
    const { getOrderFulfilmentStatus } = await import("@/lib/fulfilment/queries");
    const f = await getOrderFulfilmentStatus(orderId);
    expect(f?.basis).toBe("COMPARED_INVOICE");
    expect(f?.lines.map((l) => [l.dispatchableQuantity, l.outstandingQuantity])).toEqual([["20", "20"], ["10", "10"], ["0", "0"]]);

    const { listPlannableOrders } = await import("@/lib/trips/plan");
    const plannable = await listPlannableOrders(false);
    const mine = plannable.orders.find((o) => o.orderId === orderId);
    expect(mine).toMatchObject({ lines: 2, requestedDeliveryDate: "2099-01-05", invoiceNumbers: [`${TAG}-1`] });
  });

  it("marks it delivered without a trip, with a claim for what was rejected", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { deliverWithoutTrip } = await import("@/lib/invoice-first/deliver-without-trip");
    const today = harareToday();
    const base = { method: "CUSTOMER_COLLECTED" as const, deliveredOn: today, recipientName: "Shop receiver" };

    expect(await deliverWithoutTrip(orderId, ids.sales, { ...base, deliveredOn: "2999-01-01", lines: [{ orderLineId: lineIds[0]!, quantity: "20" }] })).toMatchObject({ ok: false, status: 400 });
    expect(await deliverWithoutTrip(orderId, ids.sales, { ...base, lines: [{ orderLineId: lineIds[0]!, quantity: "21" }] })).toMatchObject({ ok: false, status: 409 });
    expect(await deliverWithoutTrip(orderId, ids.sales, { ...base, lines: [{ orderLineId: lineIds[2]!, quantity: "1" }] })).toMatchObject({ ok: false, status: 409 });
    expect(await deliverWithoutTrip(orderId, ids.sales, { ...base, lines: [{ orderLineId: lineIds[1]!, quantity: "10", rejectedQuantity: "2", rejectionReason: "didn't like them" }] })).toMatchObject({ ok: false, status: 400 });
    expect(await prisma.dispatchRecord.count({ where: { orderId } })).toBe(0);

    const done = await deliverWithoutTrip(orderId, ids.sales, {
      ...base,
      lines: [
        { orderLineId: lineIds[0]!, quantity: "20" },
        { orderLineId: lineIds[1]!, quantity: "10", rejectedQuantity: "2", rejectionReason: "Poor Quality Product" },
      ],
    });
    expect(done).toMatchObject({ ok: true, outcome: "PARTIALLY_REJECTED" });
    if (!done.ok) return;
    expect(done.claim?.lineCount).toBe(1);

    const dispatch = await prisma.dispatchRecord.findUniqueOrThrow({
      where: { id: done.dispatchRecordId },
      select: { status: true, tripId: true, vehicleId: true, driverId: true, vehicleOrCourierReference: true, departedAt: true, deliveryRecord: { select: { recipientName: true, lines: { select: { acceptedQuantity: true, rejectedQuantity: true } } } } },
    });
    expect(dispatch).toMatchObject({ status: "DELIVERED", tripId: null, vehicleId: null, driverId: null, vehicleOrCourierReference: "Customer collected" });
    expect(dispatch.departedAt?.toISOString().slice(0, 10)).toBe(today);
    expect(dispatch.deliveryRecord?.recipientName).toBe("Shop receiver");
    expect(dispatch.deliveryRecord?.lines.map((l) => [l.acceptedQuantity.toString(), l.rejectedQuantity.toString()]).sort()).toEqual([["20", "0"], ["8", "2"]]);
    const claim = await prisma.invoiceClaim.findUniqueOrThrow({ where: { id: done.claim!.id }, select: { lines: { select: { rejectedQuantity: true, reasonCategory: true } } } });
    expect(claim.lines.map((l) => [l.rejectedQuantity?.toString(), l.reasonCategory])).toEqual([["2", "QUALITY_ISSUE"]]);

    // Nothing is left to leave, and the same goods cannot be delivered twice.
    const { getOrderFulfilmentStatus } = await import("@/lib/fulfilment/queries");
    expect((await getOrderFulfilmentStatus(orderId))?.lines.map((l) => l.dispatchableQuantity)).toEqual(["0", "0", "0"]);
    expect(await deliverWithoutTrip(orderId, ids.sales, { ...base, lines: [{ orderLineId: lineIds[0]!, quantity: "1" }] })).toMatchObject({ ok: false, status: 409 });

    const { loadSingleOrderProgress } = await import("@/lib/order-progress");
    const { getEffectiveOrderStatus } = await import("@/lib/order-display");
    const progress = await loadSingleOrderProgress(orderId);
    expect(progress).toMatchObject({ sentToInvoicing: true, compared: true });
    expect(getEffectiveOrderStatus({ status: "READY_TO_INVOICE", dispatchStatuses: ["DELIVERED"], ...progress }).label).toBe("Delivered");
  });
});
