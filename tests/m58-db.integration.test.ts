import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InvoiceReading } from "@/lib/invoice-documents/reading";

/**
 * Milestone 58 on the database: an order left in picking is compared with its invoice (comparison replaces picking),
 * a line without a price stops sending, and the product report shows ordered, supplied and lost sales from the same
 * records.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production). Rows are tagged and removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M58T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m58-"));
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

describe.skipIf(!RUN)("M58 comparison replaces picking", () => {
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
  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}-a@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.sales = (await prisma.user.create({ data: { name: `${TAG} sales`, email: `${TAG.toLowerCase()}-s@example.test`, passwordHash: "x", role: "SALESPERSON" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    products.push((await prisma.product.create({ data: { sapItemCode: `${TAG}APL`, itemName: `${TAG} Apples` }, select: { id: true } })).id);
    const order = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerPoReference: `PO-${TAG}`, customerId: ids.customer, createdById: ids.admin, source: "MANUAL", status: "PICKING", currency: "USD",
        lines: { create: [{ lineNumber: 1, originalProductDescription: "Apples", productId: products[0], sapItemCodeSnapshot: `${TAG}APL`, requestedQuantity: "20", requestedUnitCode: "KG" }] },
      },
      select: { id: true, lines: { select: { id: true } } },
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

  const reportRow = async () => {
    const { getSupplyShortfall, harareWindow } = await import("@/lib/reporting/supply-shortfall");
    return (await getSupplyShortfall(harareWindow(2))).rows.find((r) => r.sapItemCode === `${TAG}APL`);
  };

  it("does not send an order with an unpriced line", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { sendToInvoicing, orderPriceBlockers } = await import("@/lib/invoice-first/send");
    expect(await orderPriceBlockers(orderId)).toEqual(["Enter the unit price on line #1."]);
    // M67: the same order is on the list to correct, with a link to its first wrong line.
    const { ordersToFix } = await import("@/lib/orders-to-fix");
    const fix = (await ordersToFix(500)).orders.find((o) => o.orderId === orderId);
    expect(fix?.href).toMatch(new RegExp(`^/orders/${orderId}#line-\\d+$`));
    const refused = await sendToInvoicing(orderId, { id: ids.sales }, { includeCost: false });
    expect(refused).toMatchObject({ ok: false });
    expect(refused.ok ? "" : refused.message).toMatch(/unit price/);
    expect(await prisma.orderHandover.count({ where: { orderId } })).toBe(0);
    await prisma.orderLine.update({ where: { id: lineIds[0] }, data: { customerUnitPrice: "2.00" } });
    expect(await orderPriceBlockers(orderId)).toEqual([]);
  });

  it("keeps an order without an invoice out of the comparison queue (M65), and reports it as not compared yet", async () => {
    const { listComparisonQueue } = await import("@/lib/invoice-first/compare");
    expect((await listComparisonQueue(false)).rows.find((r) => r.orderId === orderId)).toBeUndefined();
    expect(await reportRow()).toMatchObject({ orderedQty: 20, orderedValue: 40, suppliedQty: 0, awaitingQty: 20, lostValue: 0 });
  });

  it("compares it: 10 of 20 supplied, the other 10 become lost sales at the unit price", async () => {
    const { prisma } = await import("@/lib/prisma");
    await invoice("1", [["APL", "10", "2.00"]]);
    const { listComparisonQueue } = await import("@/lib/invoice-first/compare");
    expect((await listComparisonQueue(false)).rows.find((r) => r.orderId === orderId)).toMatchObject({ stage: "READY_TO_COMPARE" }); // its invoice is in
    const { loadOrderComparison, recordDifferenceReason } = await import("@/lib/invoice-differences/service");
    const c = (await loadOrderComparison(orderId))!;
    expect(c.lines.map((l) => `${l.status}:${l.invoiceGap}`)).toEqual(["UNEXPLAINED:10"]);
    expect(await recordDifferenceReason(lineIds[0]!, "NOT_AVAILABLE_AT_INVOICING", null, admin())).toEqual({ ok: true });

    const { confirmComparison } = await import("@/lib/invoice-first/compare");
    expect(await confirmComparison(orderId, admin())).toEqual({ ok: true, lostSaleLines: 1 });

    const order = await prisma.customerOrder.findUniqueOrThrow({ where: { id: orderId }, select: { status: true, sentToInvoicingAt: true, comparedAt: true } });
    expect(order.status).toBe("READY_TO_INVOICE");
    expect(order.sentToInvoicingAt).not.toBeNull();
    expect(order.comparedAt).not.toBeNull();

    expect(await reportRow()).toMatchObject({ orderedQty: 20, orderedValue: 40, suppliedQty: 10, suppliedValue: 20, shortQty: 10, lostValue: 20, awaitingQty: 0, otherQty: 0 });
  });
});
