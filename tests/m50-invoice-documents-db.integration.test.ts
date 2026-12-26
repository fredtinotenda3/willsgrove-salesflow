import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InvoiceReading } from "@/lib/invoice-documents/reading";

/**
 * Milestone 50 -- uploaded SAP invoices on the database: upload and duplicate files, reading (a test reader stands in
 * for the AI), the customer/order proposal, verification (permissions, checks, duplicates, currency, the chosen
 * order, line matching, printed net/VAT/gross), replacing a SalesFlow-typed record, rejection, and that nothing
 * counts before verification.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production). Rows are tagged and removed after.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M50T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m50-"));

const pdf = (salt: string) => Buffer.from(`%PDF-1.4\n% ${salt}\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n`);

describe.skipIf(!RUN)("M50 uploaded SAP invoices on the database", () => {
  const ids = { admin: "", sales: "", clerk: "", customer: "", zwgCustomer: "", p1: "", p2: "" };
  const orderIds: string[] = [];
  const docIds: string[] = [];
  let orderId = "";
  const lineIds: string[] = [];

  const reading = (over: Partial<InvoiceReading> = {}): InvoiceReading => ({
    documentType: "FISCAL_TAX_INVOICE",
    invoiceNumber: `${TAG}-INV1`,
    invoiceDate: "22/12/2026",
    reference: `PO-${TAG}`,
    vendorInvoiceNumber: null,
    customerCode: `${TAG}-C`,
    customerName: `${TAG} TM Supermarkets - Gweru`,
    customerAddress: "194 Mutare Road, Msasa, Harare",
    currency: "USD",
    subTotal: "238.18",
    discountTotal: "0.00",
    vatTotal: "2.82",
    total: "241.00",
    fiscalVerificationCode: `${TAG}-FISCAL1`,
    pageCount: 2,
    lines: [
      { lineNumber: 1, itemCode: `${TAG}A`, description: "Apples Fuji 1.5Kg", quantity: "80.00", unit: "PKT", unitPrice: "2.75", discount: "0.00", vat: "0.00", lineTotal: "220.00", confidence: 0.95 },
      { lineNumber: 2, itemCode: `${TAG}B`, description: "Ginger Punnet 300G", quantity: "20.00", unit: "PNT", unitPrice: "0.91", discount: "0.00", vat: "2.82", lineTotal: "21.00", confidence: 0.95 },
    ],
    warnings: [],
    ...over,
  });
  const readerFor = (r: InvoiceReading) => async () => ({ ok: true as const, reading: r, provider: "ANTHROPIC" as const, model: "test", ms: 1 });

  async function upload(salt: string, actor = ids.sales, r: InvoiceReading | null = reading()) {
    const { prisma } = await import("@/lib/prisma");
    const { uploadInvoiceDocument, readAndStore } = await import("@/lib/invoice-documents/service");
    const u = await uploadInvoiceDocument({ buffer: pdf(salt), name: `${salt}.pdf` }, { id: actor, role: "SALESPERSON" }, orderId);
    if (!u.ok) throw new Error(u.message);
    docIds.push(u.id);
    if (r) await readAndStore(u.id, pdf(salt), "application/pdf", readerFor(r));
    return { id: u.id, duplicate: u.duplicate, doc: await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: u.id } }) };
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const { startPickingSession } = await import("@/lib/picking/start-picking");
    const { recordPickedLine } = await import("@/lib/picking/record-picked-line");
    const { completePickingSession } = await import("@/lib/picking/complete-picking");
    const { authorizePickingSession } = await import("@/lib/picking/authorize-picking");
    const user = (role: string, n: string, extra: Record<string, unknown> = {}) =>
      prisma.user.create({ data: { name: `${TAG} ${n}`, email: `${TAG.toLowerCase()}-${n}@example.test`, passwordHash: "x", role: role as never, ...extra }, select: { id: true } });
    ids.admin = (await user("ADMINISTRATOR", "admin")).id;
    ids.sales = (await user("SALESPERSON", "sales")).id;
    ids.clerk = (await user("SALESPERSON", "clerk", { canReconcileInvoices: true })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} TM Supermarkets (Pvt) Ltd - Gweru`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.zwgCustomer = (await prisma.customer.create({ data: { name: `${TAG} Gweru Zig`, sapCustomerCode: `${TAG}-Z`, currencyCode: "ZWG" }, select: { id: true } })).id;
    ids.p1 = (await prisma.product.create({ data: { sapItemCode: `${TAG}A`, itemName: "Apples Fuji 1.5Kg" }, select: { id: true } })).id;
    ids.p2 = (await prisma.product.create({ data: { sapItemCode: `${TAG}B`, itemName: "Ginger Punnet 300G" }, select: { id: true } })).id;

    const order = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(),
        customerPoReference: `PO-${TAG}`,
        customerId: ids.customer,
        createdById: ids.admin,
        source: "MANUAL",
        status: "RECEIVED",
        currency: "USD",
        lines: {
          create: [
            { lineNumber: 1, originalProductDescription: "Apples Fuji", productId: ids.p1, requestedQuantity: "80", requestedUnitCode: "PKT", customerUnitPrice: "2.75" },
            { lineNumber: 2, originalProductDescription: "Ginger", productId: ids.p2, requestedQuantity: "20", requestedUnitCode: "PNT", customerUnitPrice: "0.91" },
          ],
        },
      },
      select: { id: true, reference: true, lines: { orderBy: { lineNumber: "asc" }, select: { id: true } } },
    });
    orderId = order.id;
    orderIds.push(order.id);
    lineIds.push(...order.lines.map((l) => l.id));
    const s = await startPickingSession(order.id, ids.admin);
    if (!s.ok) throw new Error(s.message);
    await recordPickedLine(s.session.id, lineIds[0]!, "80.0000", "0.0000", undefined, ids.admin);
    await recordPickedLine(s.session.id, lineIds[1]!, "20.0000", "0.0000", undefined, ids.admin);
    const c = await completePickingSession(s.session.id, ids.admin);
    if (!c.ok) throw new Error(c.message);
    const a = await authorizePickingSession(s.session.id, ids.admin);
    if (!a.ok) throw new Error(a.message);
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const invoices = await prisma.sapInvoice.findMany({ where: { OR: [{ customerSapCode: { startsWith: TAG } }, { matchedOrderId: { in: orderIds } }, { lines: { some: { matchedOrderId: { in: orderIds } } } }] }, select: { id: true, importBatchId: true } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: [...invoices.map((i) => i.id), ...docIds, ...orderIds] } }, { actorId: { in: [ids.admin, ids.sales, ids.clerk] } }] } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: invoices.map((i) => i.id) } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: invoices.map((i) => i.id) } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: invoices.map((i) => i.importBatchId) } } });
    await prisma.invoiceDocument.deleteMany({ where: { id: { in: docIds } } });
    const sessions = await prisma.pickingSession.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } });
    const pickLines = await prisma.pickingLine.findMany({ where: { pickingSessionId: { in: sessions.map((s) => s.id) } }, select: { id: true } });
    const demands = await prisma.unfulfilledDemand.findMany({ where: { pickingLineId: { in: pickLines.map((l) => l.id) } }, select: { id: true } });
    await prisma.unfulfilledDemand.deleteMany({ where: { id: { in: demands.map((d) => d.id) } } });
    await prisma.pickingLine.deleteMany({ where: { id: { in: pickLines.map((l) => l.id) } } });
    await prisma.pickingSession.deleteMany({ where: { id: { in: sessions.map((s) => s.id) } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.p1, ids.p2] } } });
    await prisma.customer.deleteMany({ where: { id: { in: [ids.customer, ids.zwgCustomer] } } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.sales, ids.clerk] } } });
  });

  it("stores an upload once, refuses non-documents, and counts nothing before verification", async () => {
    const { uploadInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const { prisma } = await import("@/lib/prisma");
    const first = await upload("one");
    expect(first.duplicate).toBe(false);
    expect(first.doc.status).toBe("READ");
    const again = await uploadInvoiceDocument({ buffer: pdf("one"), name: "copy.pdf" }, { id: ids.sales, role: "SALESPERSON" }, null);
    expect(again).toEqual({ ok: true, id: first.id, duplicate: true, ids: [first.id], duplicates: 1 });
    expect(await uploadInvoiceDocument({ buffer: Buffer.from("hello, not a pdf"), name: "x.pdf" }, { id: ids.sales, role: "SALESPERSON" }, null)).toMatchObject({ ok: false, status: 400 });
    expect(await prisma.sapInvoice.count({ where: { customerSapCode: `${TAG}-C` } })).toBe(0);
  });

  it("proposes the customer by code and the order by PO reference, never by name", async () => {
    const { proposeMatch } = await import("@/lib/invoice-documents/service");
    const p = await proposeMatch(reading());
    expect(p.customer).toMatchObject({ found: true, id: ids.customer, nameAgrees: false });
    expect(p.orders).toMatchObject({ strength: "strong", proposedOrderId: orderId });
    const noPo = await proposeMatch(reading({ reference: "SOMETHING-ELSE" }));
    expect(noPo.orders).toMatchObject({ strength: "none", proposedOrderId: null });
    const byName = await proposeMatch(reading({ customerCode: "NOT-A-CODE" }));
    expect(byName.customer).toEqual({ found: false, code: "NOT-A-CODE" });
    expect(byName.orders.options).toEqual([]);
  });

  it("enforces who verifies, the checks, the customer's currency and the order's customer", async () => {
    const { verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const { id } = await upload("two");
    const base = { reading: reading({ fiscalVerificationCode: `${TAG}-F2`, invoiceNumber: `${TAG}-INV2` }), orderId, acknowledgeMismatches: false, note: null };
    expect(await verifyInvoiceDocument(id, base, { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
    const wrongTotal = { ...base, reading: { ...base.reading, total: "250.00" } };
    expect(await verifyInvoiceDocument(id, wrongTotal, { id: ids.clerk, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/do not all agree/) });
    const zwg = { ...base, reading: { ...base.reading, customerCode: `${TAG}-Z` } };
    expect(await verifyInvoiceDocument(id, zwg, { id: ids.clerk, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 400, message: expect.stringMatching(/billed in ZWG/) });
    const credit = { ...base, reading: { ...base.reading, documentType: "CREDIT_NOTE" as const } };
    expect(await verifyInvoiceDocument(id, credit, { id: ids.clerk, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 400 });
  });

  it("verifies: printed money stored, lines matched to the chosen order, audit written, and the invoice then counts", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const { loadOrderProgress } = await import("@/lib/order-progress");
    const doc = await prisma.invoiceDocument.findFirstOrThrow({ where: { id: docIds[0] } });
    const r = await verifyInvoiceDocument(doc.id, { reading: reading(), orderId, acknowledgeMismatches: false, note: null }, { id: ids.clerk, role: "SALESPERSON" });
    if (!r.ok) throw new Error(r.message);
    expect(r.matchedLines).toBe(2);

    const inv = await prisma.sapInvoice.findUniqueOrThrow({ where: { id: r.sapInvoiceId }, include: { lines: { orderBy: { lineNumber: "asc" } } } });
    expect(inv).toMatchObject({ source: "DOCUMENT_UPLOAD", sapDocNum: `${TAG}-INV1`, sapOrderReference: `PO-${TAG}`, matchedCustomerId: ids.customer, verifiedById: ids.clerk, invoiceDocumentId: doc.id, fiscalVerificationCode: `${TAG}-FISCAL1` });
    expect([inv.subtotal?.toString(), inv.taxTotal?.toString(), inv.total?.toString()]).toEqual(["238.18", "2.82", "241"]);
    expect(inv.lines[1]).toMatchObject({ matchedOrderLineId: lineIds[1], matchStatus: "AUTO_MATCHED" });
    expect([inv.lines[1]!.netAmount?.toString(), inv.lines[1]!.taxAmount?.toString(), inv.lines[1]!.grossAmount?.toString(), inv.lines[1]!.lineTotal?.toString()]).toEqual(["18.18", "2.82", "21", "18.18"]);
    expect((await prisma.invoiceDocument.findUniqueOrThrow({ where: { id: doc.id } })).status).toBe("VERIFIED");

    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: r.sapInvoiceId, action: "SAP_INVOICE_DOCUMENT_VERIFIED" } });
    expect(audit.afterData).toMatchObject({ orderId, customerId: ids.customer, changedFields: [] });

    const progress = (await loadOrderProgress([orderId])).get(orderId)!;
    expect(progress.invoiceState).toBe("FULL");

    // Verifying the same document again, or the same invoice from another scan, is refused.
    expect(await verifyInvoiceDocument(doc.id, { reading: reading(), orderId, acknowledgeMismatches: false, note: null }, { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ ok: false, status: 409 });
    const rescan = await upload("one-rescanned");
    expect(await verifyInvoiceDocument(rescan.id, { reading: reading(), orderId: null, acknowledgeMismatches: false, note: null }, { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ ok: false, status: 409, message: expect.stringMatching(/already recorded/) });
    const sameNumberNewCode = reading({ fiscalVerificationCode: null });
    expect(await verifyInvoiceDocument(rescan.id, { reading: sameNumberNewCode, orderId: null, acknowledgeMismatches: false, note: null }, { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ ok: false, status: 409 });
  });

  it("accepts disagreeing numbers only with an explicit confirmation and reason, and records what was changed", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const asRead = reading({ invoiceNumber: `${TAG}-INV3`, fiscalVerificationCode: `${TAG}-F3`, reference: "NO-SUCH-PO" });
    const { id } = await upload("three", ids.sales, asRead);
    const edited = { ...asRead, subTotal: "238.00" };
    const input = { reading: edited, orderId: null, acknowledgeMismatches: true, note: "short" };
    expect(await verifyInvoiceDocument(id, input, { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ ok: false, status: 400 });
    const r = await verifyInvoiceDocument(id, { ...input, note: "SAP prints this sub total; checked on the copy" }, { id: ids.admin, role: "ADMINISTRATOR" });
    if (!r.ok) throw new Error(r.message);
    expect(r.matchedLines).toBe(0);
    const inv = await prisma.sapInvoice.findUniqueOrThrow({ where: { id: r.sapInvoiceId }, select: { reconciliationStatus: true, matchedOrderId: true } });
    expect(inv).toEqual({ reconciliationStatus: "UNMATCHED", matchedOrderId: null });
    const audit = await prisma.auditEvent.findFirstOrThrow({ where: { entityId: r.sapInvoiceId, action: "SAP_INVOICE_DOCUMENT_VERIFIED" } });
    expect(audit.afterData).toMatchObject({ changedFields: ["subTotal"], note: "SAP prints this sub total; checked on the copy" });
  });

  it("replaces a SalesFlow-typed invoice record on the order so nothing counts twice", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    // Make the first verified invoice look like an old "Record invoice" entry, as on orders invoiced before M50.
    const first = await prisma.sapInvoice.findFirstOrThrow({ where: { sapDocNum: `${TAG}-INV1` } });
    await prisma.sapInvoice.update({ where: { id: first.id }, data: { source: "SALESFLOW_RECORD", fiscalVerificationCode: null, sapDocNum: `${TAG}-NATIVE` } });
    const { id } = await upload("four", ids.sales, reading({ invoiceNumber: `${TAG}-INV4`, fiscalVerificationCode: `${TAG}-F4` }));
    const r = await verifyInvoiceDocument(id, { reading: reading({ invoiceNumber: `${TAG}-INV4`, fiscalVerificationCode: `${TAG}-F4` }), orderId, acknowledgeMismatches: false, note: null }, { id: ids.admin, role: "ADMINISTRATOR" });
    if (!r.ok) throw new Error(r.message);
    expect(r.replacedRecords).toEqual([`${TAG}-NATIVE`]);
    expect(r.matchedLines).toBe(2);
    expect(await prisma.sapInvoice.findUniqueOrThrow({ where: { id: first.id }, select: { isCancelledOrReversed: true, reconciliationStatus: true } })).toEqual({ isCancelledOrReversed: true, reconciliationStatus: "CANCELLED_REVERSED" });
    const { loadOrderProgress } = await import("@/lib/order-progress");
    const p = (await loadOrderProgress([orderId])).get(orderId)!;
    expect(p.invoicedQuantity).toBe(p.authorizedQuantity);
  });

  it("rejects with a reason, and a rejected document cannot be verified", async () => {
    const { rejectInvoiceDocument, verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const { id } = await upload("five", ids.sales, null);
    expect(await rejectInvoiceDocument(id, "too short", { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ ok: false, status: 400 });
    expect(await rejectInvoiceDocument(id, "Not our invoice, a supplier statement", { id: ids.sales, role: "SALESPERSON" })).toMatchObject({ ok: false, status: 403 });
    expect(await rejectInvoiceDocument(id, "Not our invoice, a supplier statement", { id: ids.admin, role: "ADMINISTRATOR" })).toEqual({ ok: true });
    expect(await verifyInvoiceDocument(id, { reading: reading({ invoiceNumber: `${TAG}-INV5`, fiscalVerificationCode: `${TAG}-F5` }), orderId: null, acknowledgeMismatches: false, note: null }, { id: ids.admin, role: "ADMINISTRATOR" })).toMatchObject({ ok: false, status: 409 });
  });

  it("migration backfill marks old typed invoices as SALESFLOW_RECORD (the same SQL as the migration)", async () => {
    const { prisma } = await import("@/lib/prisma");
    const b = await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: "t", uploadedById: ids.admin, columnMapping: {}, totalRows: 0, importedInvoiceCount: 1, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } });
    const native = await prisma.sapInvoice.create({ data: { importBatchId: b.id, sapDocNum: `${TAG}-OLD`, customerSapCode: `${TAG}-C`, rawSourceData: { source: "NATIVE_RECORDING" } }, select: { id: true } });
    const csv = await prisma.sapInvoice.create({ data: { importBatchId: b.id, sapDocNum: `${TAG}-CSV`, customerSapCode: `${TAG}-C`, rawSourceData: { DocNum: "1" } }, select: { id: true } });
    await prisma.$executeRawUnsafe(`UPDATE "SapInvoice" SET "source" = 'SALESFLOW_RECORD' WHERE "rawSourceData"->>'source' = 'NATIVE_RECORDING' AND id IN ('${native.id}', '${csv.id}')`);
    const rows = await prisma.sapInvoice.findMany({ where: { id: { in: [native.id, csv.id] } }, select: { id: true, source: true } });
    expect(Object.fromEntries(rows.map((r) => [r.id, r.source]))).toEqual({ [native.id]: "SALESFLOW_RECORD", [csv.id]: "CSV_IMPORT" });
  });
});
