import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InvoiceReading } from "@/lib/invoice-documents/reading";

/**
 * Milestone 51 -- ordered vs picked vs invoiced on the database: partial invoices, a line left off, an extra product,
 * order progress counted line by line, recorded reasons (permissions, notes, history, outdated reasons), a second
 * invoice, SAP cancellations, over-invoicing and the cross-order list.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production). Rows are tagged and removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M51T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m51-"));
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

describe.skipIf(!RUN)("M51 ordered vs invoiced on the database", () => {
  const ids = { admin: "", sales: "", customer: "" };
  const products: string[] = [];
  const docIds: string[] = [];
  let orderId = "";
  const lineIds: string[] = [];
  const invoiceIds: string[] = [];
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
    invoiceIds.push(v.sapInvoiceId);
    return v.sapInvoiceId;
  }
  const status = async () => {
    const { loadOrderComparison } = await import("@/lib/invoice-differences/service");
    const c = (await loadOrderComparison(orderId))!;
    return { c, s: c.lines.map((l) => `${l.status}:${l.invoiceGap}`) };
  };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const { startPickingSession } = await import("@/lib/picking/start-picking");
    const { recordPickedLine } = await import("@/lib/picking/record-picked-line");
    const { completePickingSession } = await import("@/lib/picking/complete-picking");
    const { authorizePickingSession } = await import("@/lib/picking/authorize-picking");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}-a@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.sales = (await prisma.user.create({ data: { name: `${TAG} sales`, email: `${TAG.toLowerCase()}-s@example.test`, passwordHash: "x", role: "SALESPERSON" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    for (const code of ["APL", "BAN", "POT", "XTR"]) products.push((await prisma.product.create({ data: { sapItemCode: `${TAG}${code}`, itemName: code }, select: { id: true } })).id);
    const order = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerPoReference: `PO-${TAG}`, customerId: ids.customer, createdById: ids.admin, source: "MANUAL", status: "RECEIVED", currency: "USD",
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
    const s = await startPickingSession(order.id, ids.admin);
    if (!s.ok) throw new Error(s.message);
    for (const [i, qty] of ["20", "15", "25"].entries()) await recordPickedLine(s.session.id, lineIds[i]!, `${qty}.0000`, "0.0000", undefined, ids.admin);
    const c = await completePickingSession(s.session.id, ids.admin);
    if (!c.ok) throw new Error(c.message);
    const a = await authorizePickingSession(s.session.id, ids.admin);
    if (!a.ok) throw new Error(a.message);
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const invs = await prisma.sapInvoice.findMany({ where: { customerSapCode: `${TAG}-C` }, select: { id: true, importBatchId: true } });
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: [ids.admin, ids.sales] } } });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { orderId } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: invs.map((i) => i.importBatchId) } } });
    await prisma.invoiceDocument.deleteMany({ where: { id: { in: docIds } } });
    const sessions = await prisma.pickingSession.findMany({ where: { orderId }, select: { id: true } });
    await prisma.pickingLine.deleteMany({ where: { pickingSessionId: { in: sessions.map((x) => x.id) } } });
    await prisma.pickingSession.deleteMany({ where: { orderId } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId } });
    await prisma.orderLine.deleteMany({ where: { orderId } });
    await prisma.customerOrder.deleteMany({ where: { id: orderId } });
    await prisma.product.deleteMany({ where: { id: { in: products } } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.sales] } } });
  });

  it("compares each line and lists the extra product; nothing is called a stock shortage", async () => {
    const { loadOrderProgress } = await import("@/lib/order-progress");
    const before = await status();
    expect(before.s).toEqual(["AWAITING_INVOICE:20", "AWAITING_INVOICE:15", "AWAITING_INVOICE:25"]);
    await invoice("1", [["APL", "20", "2.00"], ["BAN", "10", "1.00"], ["XTR", "3", "4.00"]]);
    const { c, s } = await status();
    expect(s).toEqual(["FULLY_INVOICED:0", "UNEXPLAINED:5", "UNEXPLAINED:25"]);
    expect(c.extras).toMatchObject([{ sapItemCode: `${TAG}XTR`, quantity: "3", why: "not matched" }]);
    expect(c.needsAttention).toBe(3);
    // The invoice carries an extra line, so its header has no single order -- progress still counts it, per line.
    const p = (await loadOrderProgress([orderId])).get(orderId)!;
    expect([p.invoiceState, p.invoicedQuantity]).toEqual(["PARTIAL", "30"]);
  });

  it("records reasons: who may, which need a note, history kept, and the order line untouched", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { recordDifferenceReason } = await import("@/lib/invoice-differences/service");
    expect(await recordDifferenceReason(lineIds[2]!, "CUSTOMER_CANCELLED", null, { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
    expect(await recordDifferenceReason(lineIds[2]!, "OTHER", null, admin())).toMatchObject({ ok: false, status: 400 });
    expect(await recordDifferenceReason(lineIds[0]!, "CUSTOMER_CANCELLED", null, admin())).toMatchObject({ ok: false, status: 400 }); // nothing to explain
    expect(await recordDifferenceReason(lineIds[2]!, "OMITTED_FROM_INVOICE", null, admin())).toEqual({ ok: true });
    expect(await recordDifferenceReason(lineIds[2]!, "CUSTOMER_CANCELLED", null, admin())).toEqual({ ok: true });
    expect(await recordDifferenceReason(lineIds[1]!, "AWAITING_FURTHER_INVOICE", null, admin())).toEqual({ ok: true });
    const { c, s } = await status();
    expect(s).toEqual(["FULLY_INVOICED:0", "EXPLAINED:5", "EXPLAINED:25"]);
    expect(c.lines[2]).toMatchObject({ historyCount: 2, latest: { reason: "CUSTOMER_CANCELLED", pickedQuantity: "25", invoicedQuantity: "0" } });
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: lineIds[2]! }, select: { requestedQuantity: true } });
    expect(line.requestedQuantity.toString()).toBe("25");
    expect(await prisma.auditEvent.count({ where: { action: "ORDER_LINE_INVOICE_DIFFERENCE_EXPLAINED", entityId: lineIds[2]! } })).toBe(2);
  });

  it("a second invoice closes the gap; cancelling it in SAP reopens it and the old reason applies again", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { cancelSapInvoice } = await import("@/lib/invoice-differences/service");
    const second = await invoice("2", [["BAN", "5", "1.00"]]);
    expect((await status()).s).toEqual(["FULLY_INVOICED:0", "FULLY_INVOICED:0", "EXPLAINED:25"]);

    expect(await cancelSapInvoice(second, "Cancelled to reissue", { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
    expect(await cancelSapInvoice(second, "short", admin())).toMatchObject({ ok: false, status: 400 });
    expect(await cancelSapInvoice(second, "SAP cancelled it to reissue with the right price", admin())).toEqual({ ok: true });
    expect(await cancelSapInvoice(second, "SAP cancelled it to reissue with the right price", admin())).toMatchObject({ ok: false, status: 409 });
    const inv = await prisma.sapInvoice.findUniqueOrThrow({ where: { id: second }, select: { isCancelledOrReversed: true, cancelledById: true, reconciliationStatus: true } });
    expect(inv).toEqual({ isCancelledOrReversed: true, cancelledById: ids.admin, reconciliationStatus: "CANCELLED_REVERSED" });
    const { c, s } = await status();
    expect(s).toEqual(["FULLY_INVOICED:0", "EXPLAINED:5", "EXPLAINED:25"]);
    expect(c.invoices.find((i) => i.id === second)).toMatchObject({ cancelled: true, canCancel: false });
  });

  it("more than was picked is never matched silently; a reason given for other quantities goes out of date", async () => {
    const { prisma } = await import("@/lib/prisma");
    const third = await invoice("3", [["APL", "2", "2.00"], ["BAN", "1", "1.00"]]);
    const { c, s } = await status();
    // The matcher will not put more on the apples line than is left, so the extra 2 kg is listed for a person.
    expect(s).toEqual(["FULLY_INVOICED:0", "REASON_OUTDATED:4", "EXPLAINED:25"]);
    expect(c.extras.map((e) => [e.sapItemCode, e.quantity, e.why])).toContainEqual([`${TAG}APL`, "2", "not matched"]);
    // If someone matches it by hand anyway, the line shows as invoiced above what was picked.
    await prisma.sapInvoiceLine.updateMany({ where: { sapInvoiceId: third, sapItemCode: `${TAG}APL` }, data: { matchedOrderId: orderId, matchedOrderLineId: lineIds[0]! } });
    expect((await status()).s[0]).toBe("OVER_INVOICED:-2");
  });

  it("lists what still needs a person across orders", async () => {
    const { listDifferences } = await import("@/lib/invoice-differences/service");
    const list = await listDifferences();
    const mine = list.rows.filter((r) => r.orderId === orderId).map((r) => r.line.status);
    expect(mine).toEqual(["OVER_INVOICED", "REASON_OUTDATED"]);
    expect(list.extras.filter((e) => e.orderId === orderId)).toHaveLength(1);
  });

  it("refuses to cancel an invoice typed in SalesFlow", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { cancelSapInvoice } = await import("@/lib/invoice-differences/service");
    await prisma.sapInvoice.update({ where: { id: invoiceIds[2]! }, data: { source: "SALESFLOW_RECORD" } });
    expect(await cancelSapInvoice(invoiceIds[2]!, "Trying to cancel a typed record", admin())).toMatchObject({ ok: false, status: 409 });
  });
});
