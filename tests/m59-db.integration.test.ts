import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Milestone 59 on the database: one PDF of several SAP invoices is split and read from its text, verified, compared,
 * reset and compared again, and shown on the order-vs-invoice page. All data is synthetic and tagged.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M59T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m59-"));
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-only-secret";

type Inv = { number: string; po: string; rows: [code: string, qty: string, price: string][] };

async function sapPdf(invoices: Inv[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Courier);
  for (const inv of invoices) {
    const totals = inv.rows.map(([, q, p]) => (Number(q) * Number(p)).toFixed(2));
    const sum = totals.reduce((s, t) => s + Number(t), 0).toFixed(2);
    const lines = [
      "                                                  FISCAL TAX INVOICE",
      `Number : ${inv.number}`, "Date : 23/12/2026", `Reference : ${inv.po}`, `Customer Code : ${TAG}-C`, "Customer Name : Test Shop",
      "Line   Item              Description                Quantity     Unit    Price      Discount       VAT             Total",
      ...inv.rows.map(([code, q, p], i) => `   ${i + 1}    ${TAG}${code}    ${code} loose        ${q}     KG      ${p}       0.00        0.00      ${totals[i]}`),
      "Received in Good Order", `Sub Total   USD ${sum}`, "Discount   USD 0.00", "VAT Total   USD 0.00", `Total       USD ${sum}`,
    ];
    const page = doc.addPage([842, 595]);
    lines.forEach((l, i) => page.drawText(l, { x: 20, y: 570 - i * 14, size: 7, font }));
  }
  return Buffer.from(await doc.save());
}

describe.skipIf(!RUN)("M59 on the database", () => {
  const ids = { admin: "", sales: "", customer: "" };
  const products: string[] = [];
  const orderIds: string[] = [];
  let docIds: string[] = [];
  let file: Buffer;
  const admin = () => ({ id: ids.admin, role: "ADMINISTRATOR" });
  const insight = async (includeCosts = false) => {
    const { getInsight } = await import("@/lib/insights/queries");
    return getInsight({ from: "2026-12-01", to: "2027-01-31", currency: "USD", customerId: ids.customer, stage: "all" }, { includeCosts });
  };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}-a@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.sales = (await prisma.user.create({ data: { name: `${TAG} sales`, email: `${TAG.toLowerCase()}-s@example.test`, passwordHash: "x", role: "SALESPERSON" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    for (const code of ["APL", "BAN"]) products.push((await prisma.product.create({ data: { sapItemCode: `${TAG}${code}`, itemName: code }, select: { id: true } })).id);
    for (const po of ["A", "B"]) {
      const order = await prisma.customerOrder.create({
        data: {
          reference: generateOrderReference(), customerPoReference: `${TAG}-PO${po}`, customerId: ids.customer, createdById: ids.admin, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD",
          requestedDeliveryDate: new Date("2099-01-05T00:00:00.000Z"),
          lines: { create: [
            { lineNumber: 1, originalProductDescription: "Apples", productId: products[0], requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2.00" },
            { lineNumber: 2, originalProductDescription: "Bananas", productId: products[1], requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "1.00" },
          ] },
        },
        select: { id: true },
      });
      orderIds.push(order.id);
    }
    file = await sapPdf([
      { number: `${TAG}-1`, po: `order no ${TAG}-POA`, rows: [["APL", "10.00", "2.00"], ["BAN", "6.00", "1.00"]] },
      { number: `${TAG}-2`, po: `${TAG}-POB`, rows: [["APL", "10.00", "2.00"], ["BAN", "10.00", "1.00"]] },
    ]);
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const invs = await prisma.sapInvoice.findMany({ where: { customerSapCode: `${TAG}-C` }, select: { id: true, importBatchId: true } });
    const demands = await prisma.unfulfilledDemand.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } });
    await prisma.lostSaleRecord.deleteMany({ where: { unfulfilledDemandId: { in: demands.map((d) => d.id) } } });
    await prisma.unfulfilledDemand.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.auditEvent.deleteMany({ where: { actorId: { in: [ids.admin, ids.sales] } } });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: invs.map((i) => i.importBatchId) } } });
    await prisma.invoiceDocument.deleteMany({ where: { uploadedById: { in: [ids.admin, ids.sales] } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.product.deleteMany({ where: { id: { in: products } } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.sales] } } });
  });

  it("assembles parts only for the user who uploaded them", async () => {
    const { storeUploadPart, assembleUploadParts } = await import("@/lib/invoice-documents/parts");
    const a = await storeUploadPart("u1", Buffer.from("abc"));
    const b = await storeUploadPart("u1", Buffer.from("def"));
    expect(await assembleUploadParts("u2", [a, b], 100)).toBeNull();
    expect(await assembleUploadParts("u1", [`x${a}`], 100)).toBeNull();
    expect(await assembleUploadParts("u1", [a, b], 4)).toBeNull();
    expect((await assembleUploadParts("u1", [a, b], 100))?.toString()).toBe("abcdef");
    expect(await assembleUploadParts("u1", [a, b], 100)).toBeNull(); // parts are deleted once used
  });

  it("splits one PDF into its invoices, reads them without AI and proposes each order by PO", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { uploadInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const u = await uploadInvoiceDocument({ buffer: file, name: "route.pdf" }, { id: ids.sales, role: "SALESPERSON" }, null);
    expect(u).toMatchObject({ ok: true, duplicate: false, duplicates: 0 });
    if (!u.ok) return;
    docIds = u.ids;
    expect(docIds).toHaveLength(2);
    const docs = await prisma.invoiceDocument.findMany({ where: { id: { in: docIds } }, orderBy: { originalFileName: "asc" }, select: { id: true, status: true, extraction: true } });
    expect(docs.map((d) => [d.status, (d.extraction as { provider: string }).provider])).toEqual([["READ", "PDF_TEXT"], ["READ", "PDF_TEXT"]]);
    const { buildBatchRows } = await import("@/lib/invoice-documents/batch");
    const rows = await buildBatchRows(docs);
    expect(rows.map((r) => [r.problem, r.proposedOrderId])).toEqual([[null, orderIds[0]], [null, orderIds[1]]]);
    const again = await uploadInvoiceDocument({ buffer: file, name: "route.pdf" }, { id: ids.sales, role: "SALESPERSON" }, null);
    expect(again).toMatchObject({ ok: true, duplicate: true, duplicates: 2 });

    const { verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    for (const [i, row] of rows.entries()) {
      const v = await verifyInvoiceDocument(row.id, { reading: row.reading, orderId: orderIds[i]!, acknowledgeMismatches: false, note: null }, admin());
      expect(v).toMatchObject({ ok: true });
    }
  });

  it("compares, resets with a reason, and compares again without counting the loss twice", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { confirmComparison } = await import("@/lib/invoice-first/compare");
    const { recordDifferenceReason } = await import("@/lib/invoice-differences/service");
    const { listComparedOrders, reopenComparisons } = await import("@/lib/invoice-first/reopen");
    const lines = await prisma.orderLine.findMany({ where: { orderId: orderIds[0]! }, orderBy: { lineNumber: "asc" }, select: { id: true } });
    expect(await recordDifferenceReason(lines[1]!.id, "NOT_AVAILABLE_AT_INVOICING", null, admin())).toEqual({ ok: true });
    const demands = () => prisma.unfulfilledDemand.count({ where: { orderId: orderIds[0]!, source: "INVOICE_COMPARISON" } });

    expect(await confirmComparison(orderIds[0]!, admin())).toMatchObject({ ok: true });
    expect(await demands()).toBe(1);
    expect((await listComparedOrders()).some((o) => o.orderId === orderIds[0])).toBe(true);

    expect(await reopenComparisons([orderIds[0]!], "Starting again after testing", { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
    expect(await reopenComparisons([orderIds[0]!], "short", admin())).toMatchObject({ ok: false, status: 400 });
    const reset = await reopenComparisons([orderIds[0]!, orderIds[1]!], "Starting again after testing", admin());
    expect(reset).toMatchObject({ ok: true, lostSalesRemoved: 1 });
    if (reset.ok) expect([reset.reopened.length, reset.refused.map((r) => r.reason)]).toEqual([1, ["it is not compared"]]);
    expect(await demands()).toBe(0);
    expect((await prisma.customerOrder.findUniqueOrThrow({ where: { id: orderIds[0]! } })).comparedAt).toBeNull();
    expect(await prisma.sapInvoice.count({ where: { assignedOrderId: orderIds[0]! } })).toBe(1); // the invoice stays
    expect(await prisma.auditEvent.count({ where: { entityId: orderIds[0]!, action: "ORDER_COMPARISON_REOPENED" } })).toBe(1);

    expect(await confirmComparison(orderIds[0]!, admin())).toMatchObject({ ok: true });
    expect(await demands()).toBe(1);
  });

  it("shows ordered against invoiced, with no cost figures unless asked", async () => {
    const data = await insight();
    expect(data.orders).toHaveLength(2);
    expect(data.summary).toMatchObject({ orderValue: "60.00", invoiceValue: "56.00", variance: "-4.00", exceptions: 1 });
    expect(data.orders.every((o) => o.stage === "NO_TRIP" && o.trip === null)).toBe(true);
    expect(data.money.size).toBe(0);
  });

  it("does not count a USD order in the ZWG view", async () => {
    const { getInsight } = await import("@/lib/insights/queries");
    const zwg = await getInsight({ from: "2026-12-01", to: "2027-01-31", currency: "ZWG", customerId: ids.customer, stage: "all" }, { includeCosts: false });
    expect(zwg.orders).toHaveLength(0);
  });
});
