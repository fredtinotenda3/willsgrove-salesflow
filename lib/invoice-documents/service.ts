import "server-only";
import { COMPARABLE_STATUSES } from "@/lib/invoice-first/core";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { getStorageDriver } from "@/lib/storage";
import { sniffContentType } from "@/lib/storage/content-sniff";
import { normalizeMatchText } from "@/lib/matching/normalize";
import { recomputeInvoiceHeaderStatus, runAutoMatchForInvoice } from "@/lib/invoice-reconciliation/match-invoice";
import { readInvoiceDocument } from "./read";
import { extractPdfText } from "@/lib/po-parse/pdf-text";
import { parseSapInvoicePages, type TextInvoice } from "./sap-text";
import { splitPdf } from "./split";
import { invoiceReadingSchema, emptyReading, type InvoiceReading } from "./reading";
import { checkReading, computeMoney, parseInvoiceDate, toScaled, fromScaled, type InvoiceChecks } from "./checks";
import { mayVerifyInvoices } from "./access";
import { normRef, samePo } from "./reference";
import { findOrderByPo, poNotice } from "./po-search";
export { normRef };

/**
 * Milestone 50 -- uploaded SAP invoices: upload, read, propose, verify, reject.
 *
 * Invariants:
 *   - Nothing counts until a person verifies: the SapInvoice row (which every report, order progress and delivered
 *     orders read) is created only by verifyInvoiceDocument, in one transaction with its lines and audit.
 *   - The customer is identified by the printed SAP customer code only. Name and address are shown as
 *     corroboration; similar names are never enough (there are 9 "TM ... Gweru" business partners).
 *   - An order is proposed only when the printed Reference equals that customer's order PO reference. A person
 *     confirms it, chooses another of that customer's orders, or leaves the invoice unassigned.
 *   - Duplicates are refused: the same file (sha256), the same fiscal verification code, or the same customer code
 *     and invoice number from SAP already on record.
 *   - Amounts are stored as printed: net = line total - VAT, VAT, gross = line total; never quantity x price.
 */
export const MAX_INVOICE_DOCUMENT_BYTES = 15 * 1024 * 1024;
const MIME: Record<string, string> = { pdf: "application/pdf", jpeg: "image/jpeg", png: "image/png" };
const ACTIVE_ORDER_STATUSES = ["RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED", "PICKING", "READY_TO_INVOICE"] as const;

type Actor = { id: string; role: string };
export type Fail = { ok: false; status: number; message: string };

export type StoredExtraction = {
  /** PDF_TEXT (M59): read from the PDF's own text layer, no AI provider. */
  provider: "ANTHROPIC" | "NONE" | "PDF_TEXT";
  model: string | null;
  readAt: string;
  ms: number;
  /** The reading exactly as produced (null when reading failed). */
  reading: InvoiceReading | null;
  checks: InvoiceChecks | null;
};

// ---------------------------------------------------------------------------------------------------------------
// Upload and read
// ---------------------------------------------------------------------------------------------------------------

export type UploadResult = { ok: true; id: string; duplicate: boolean; /** M59: every invoice found in the file. */ ids: string[]; duplicates: number };

export async function uploadInvoiceDocument(file: { buffer: Buffer; name: string }, actor: Actor, orderHintId: string | null): Promise<UploadResult | Fail> {
  if (file.buffer.length === 0) return { ok: false, status: 400, message: "The file is empty." };
  if (file.buffer.length > MAX_INVOICE_DOCUMENT_BYTES) return { ok: false, status: 413, message: "The file is larger than 15 MB." };
  const sniffed = sniffContentType(file.buffer);
  const mimeType = MIME[sniffed];
  if (!mimeType) return { ok: false, status: 400, message: "Upload the invoice as a PDF, JPEG or PNG." };

  let hint: string | null = null;
  if (orderHintId) hint = (await prisma.customerOrder.findUnique({ where: { id: orderHintId }, select: { id: true } }))?.id ?? null;

  const checksum = sha256(file.buffer);
  const found = readSapText(file.buffer, mimeType);
  const existing = await prisma.invoiceDocument.findUnique({ where: { checksum }, select: { id: true, status: true } });
  // The same file again. A multi-invoice file kept whole by an earlier version (never verified) is split now.
  if (existing && (!found || found.length === 1 || existing.status === "VERIFIED")) return { ok: true, id: existing.id, duplicate: true, ids: [existing.id], duplicates: 1 };

  const baseName = (file.name || "invoice").slice(0, 160);
  if (found && found.length > 1) {
    // The earlier whole-file copy is closed so that it cannot be verified as though it were one invoice.
    if (existing) {
      await prisma.invoiceDocument.updateMany({
        where: { id: existing.id, status: { in: ["UPLOADED", "READ", "READ_FAILED"] } },
        data: { status: "REJECTED", rejectionReason: "Split into one document per invoice.", reviewedById: actor.id, reviewedAt: new Date() },
      });
    }
    const parts = await splitPdf(file.buffer, found.map((f) => f.pages));
    const ids: string[] = [];
    let duplicates = 0;
    for (const [i, f] of found.entries()) {
      const number = f.reading.invoiceNumber!;
      // Keyed on the source file and the invoice number: saved PDFs carry timestamps, so their bytes are not stable.
      const stored = await storeDocument({ buffer: parts[i]!, extension: "pdf", mimeType, name: `${baseName.replace(/\.pdf$/i, "")} - ${number}.pdf`, checksum: sha256(Buffer.from(`${checksum}:${number}`)), hint, actorId: actor.id });
      if (stored.duplicate) duplicates += 1;
      else await saveTextReading(stored.id, f.reading);
      ids.push(stored.id);
    }
    return { ok: true, id: ids[0]!, duplicate: duplicates === ids.length, ids, duplicates };
  }

  const stored = await storeDocument({ buffer: file.buffer, extension: sniffed === "jpeg" ? "jpg" : sniffed, mimeType, name: baseName, checksum, hint, actorId: actor.id });
  if (!stored.duplicate) {
    if (found) await saveTextReading(stored.id, found[0]!.reading);
    else await readAndStore(stored.id, file.buffer, mimeType);
  }
  return { ok: true, id: stored.id, duplicate: stored.duplicate, ids: [stored.id], duplicates: stored.duplicate ? 1 : 0 };
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** The invoices in a PDF's text layer, or null (a scan, a photo, or some other layout). */
function readSapText(buffer: Buffer, mimeType: string): TextInvoice[] | null {
  if (mimeType !== "application/pdf") return null;
  try {
    const text = extractPdfText(buffer);
    return text.ok ? parseSapInvoicePages(text.pages) : null;
  } catch (error) {
    console.error("Reading the invoice's text layer failed:", error);
    return null;
  }
}

async function storeDocument(d: { buffer: Buffer; extension: string; mimeType: string; name: string; checksum: string; hint: string | null; actorId: string }): Promise<{ id: string; duplicate: boolean }> {
  const before = await prisma.invoiceDocument.findUnique({ where: { checksum: d.checksum }, select: { id: true } });
  if (before) return { id: before.id, duplicate: true };
  const stored = await getStorageDriver().put(d.buffer, d.extension);
  try {
    const row = await prisma.invoiceDocument.create({
      data: { storageKey: stored.storageKey, originalFileName: d.name.slice(0, 200), mimeType: d.mimeType, fileSize: d.buffer.length, checksum: d.checksum, orderHintId: d.hint, uploadedById: d.actorId },
      select: { id: true },
    });
    return { id: row.id, duplicate: false };
  } catch (error) {
    await getStorageDriver().delete(stored.storageKey);
    // Two uploads of the same file at once: the unique checksum lets one win; the other returns it.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const again = await prisma.invoiceDocument.findUniqueOrThrow({ where: { checksum: d.checksum }, select: { id: true } });
      return { id: again.id, duplicate: true };
    }
    throw error;
  }
}

async function saveTextReading(docId: string, reading: InvoiceReading): Promise<void> {
  await readAndStoreOutcome(docId, { provider: "PDF_TEXT", model: null, readAt: new Date().toISOString(), ms: 0, reading, checks: checkReading(reading) }, null);
}

async function readAndStoreOutcome(docId: string, extraction: StoredExtraction, error: string | null): Promise<void> {
  await prisma.invoiceDocument.updateMany({
    where: { id: docId, status: { in: ["UPLOADED", "READ", "READ_FAILED"] } },
    data: { status: extraction.reading ? "READ" : "READ_FAILED", extraction: extraction as unknown as Prisma.InputJsonValue, extractionError: error },
  });
}

/** Reads (or re-reads) a stored document and records the outcome. Never touches a verified or rejected one. */
export async function readAndStore(docId: string, buffer: Buffer, mimeType: string, reader = readInvoiceDocument): Promise<void> {
  const outcome = await reader(buffer, mimeType);
  const extraction: StoredExtraction = outcome.ok
    ? { provider: outcome.provider, model: outcome.model, readAt: new Date().toISOString(), ms: outcome.ms, reading: outcome.reading, checks: checkReading(outcome.reading) }
    : { provider: outcome.provider, model: null, readAt: new Date().toISOString(), ms: outcome.ms, reading: null, checks: null };
  await readAndStoreOutcome(docId, extraction, outcome.ok ? null : outcome.error);
}

export async function rereadInvoiceDocument(docId: string): Promise<{ ok: true } | Fail> {
  const doc = await prisma.invoiceDocument.findUnique({ where: { id: docId }, select: { status: true, storageKey: true, mimeType: true } });
  if (!doc) return { ok: false, status: 404, message: "Document not found." };
  if (doc.status === "VERIFIED" || doc.status === "REJECTED") return { ok: false, status: 409, message: "This document is already closed." };
  const bytes = await getStorageDriver().get(doc.storageKey);
  if (!bytes) return { ok: false, status: 500, message: "The stored file is missing." };
  const found = readSapText(bytes, doc.mimeType);
  if (found?.length === 1) await saveTextReading(docId, found[0]!.reading);
  else await readAndStore(docId, bytes, doc.mimeType);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Proposal: customer and order
// ---------------------------------------------------------------------------------------------------------------

export type CustomerProposal =
  | { found: false; code: string | null }
  | { found: true; id: string; code: string; name: string; currencyCode: string | null; nameAgrees: boolean | null };
export type OrderOption = { id: string; reference: string; customerPoReference: string | null; status: string; createdAt: string; matchesReference: boolean };
export type OrderProposal = {
  /** strong: exactly one order of this customer has the printed reference; ambiguous: several; none: no order has it. */
  strength: "strong" | "ambiguous" | "none" | "no-customer";
  proposedOrderId: string | null;
  options: OrderOption[];
  /** M82: why no order was found by the PO number, in one sentence; null when one was. */
  notice: string | null;
};
export type NativeRecord = { id: string; sapDocNum: string; replaceable: boolean; whyNot: string | null };

/** SAP prints the customer's PO in both fields; when Reference is empty, Vendor Inv# is used. */
export const printedReference = (r: Pick<InvoiceReading, "reference" | "vendorInvoiceNumber">): string | null => r.reference?.trim() || r.vendorInvoiceNumber?.trim() || null;

export async function proposeMatch(reading: InvoiceReading): Promise<{ customer: CustomerProposal; orders: OrderProposal }> {
  const code = reading.customerCode?.trim() ?? null;
  if (!code) return { customer: { found: false, code: null }, orders: { strength: "no-customer", proposedOrderId: null, options: [], notice: null } };
  const customer = await prisma.customer.findFirst({
    where: { sapCustomerCode: { equals: code, mode: "insensitive" }, isDemo: false },
    select: { id: true, sapCustomerCode: true, name: true, currencyCode: true },
  });
  if (!customer) return { customer: { found: false, code }, orders: { strength: "no-customer", proposedOrderId: null, options: [], notice: null } };

  const printed = reading.customerName ? normalizeMatchText(reading.customerName) : null;
  const nameAgrees = printed === null ? null : normalizeMatchText(customer.name) === printed;

  const orders = await prisma.customerOrder.findMany({
    where: { customerId: customer.id, status: { in: [...ACTIVE_ORDER_STATUSES] }, isDemo: false },
    orderBy: { createdAt: "desc" },
    take: 30,
    select: { id: true, reference: true, customerPoReference: true, status: true, createdAt: true },
  });
  const printedPo = printedReference(reading);
  const found = await findOrderByPo(prisma, customer.id, printedPo);
  const hitIds = found.kind === "one" ? [found.order.id] : found.kind === "many" ? found.orders.map((o) => o.id) : [];
  const older = hitIds.filter((id) => !orders.some((o) => o.id === id));
  if (older.length > 0) orders.push(...(await prisma.customerOrder.findMany({ where: { id: { in: older } }, select: { id: true, reference: true, customerPoReference: true, status: true, createdAt: true } })));
  const ref = normRef(printedPo);
  const options = orders.map((o) => ({
    id: o.id,
    reference: o.reference,
    customerPoReference: o.customerPoReference,
    status: o.status,
    createdAt: o.createdAt.toISOString(),
    matchesReference: (hitIds.length > 0 ? hitIds.includes(o.id) : samePo(o.customerPoReference, printedPo)) || (ref !== "" && normRef(o.reference) === ref),
  }));
  const hits = options.filter((o) => o.matchesReference);
  return {
    customer: { found: true, id: customer.id, code: customer.sapCustomerCode ?? code, name: customer.name, currencyCode: customer.currencyCode, nameAgrees },
    orders: {
      strength: hits.length === 1 ? "strong" : hits.length > 1 ? "ambiguous" : "none",
      proposedOrderId: hits.length === 1 ? hits[0]!.id : null,
      options: [...hits, ...options.filter((o) => !o.matchesReference)],
      notice: hits.length === 1 ? null : poNotice(found),
    },
  };
}

/** SalesFlow-typed invoices ("Record invoice") still counting on an order, and whether one may be replaced. */
export async function nativeRecordsOn(orderId: string): Promise<NativeRecord[]> {
  const rows = await prisma.sapInvoice.findMany({
    where: { source: "SALESFLOW_RECORD", isCancelledOrReversed: false, OR: [{ matchedOrderId: orderId }, { lines: { some: { matchedOrderId: orderId } } }] },
    select: { id: true, sapDocNum: true, deliveryRecord: { select: { id: true } }, _count: { select: { claims: true, creditNotes: true } } },
  });
  return rows.map((r) => {
    const whyNot = r.deliveryRecord ? "its delivery outcome is recorded against it" : r._count.claims > 0 ? "claims are filed against it" : r._count.creditNotes > 0 ? "credit notes are recorded against it" : null;
    return { id: r.id, sapDocNum: r.sapDocNum, replaceable: whyNot === null, whyNot };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Verify / reject
// ---------------------------------------------------------------------------------------------------------------

export type VerifyInput = {
  reading: unknown;
  /** The order to link, or null to keep the invoice unassigned to an order. */
  orderId: string | null;
  /** Required when the checks found mismatches: the person confirms the document really prints these numbers. */
  acknowledgeMismatches: boolean;
  note: string | null;
};

export type VerifyResult = { ok: true; sapInvoiceId: string; matchedLines: number; replacedRecords: string[] } | Fail;

export async function verifyInvoiceDocument(docId: string, input: VerifyInput, actor: Actor): Promise<VerifyResult> {
  if (!(await mayVerifyInvoices(actor))) return { ok: false, status: 403, message: "Only managers, administrators or users allowed to verify invoices can do this." };
  const parsed = invoiceReadingSchema.safeParse(input.reading);
  if (!parsed.success) return { ok: false, status: 400, message: `The invoice data is not valid: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}` };
  const reading = parsed.data;
  const checks = checkReading(reading);
  if (checks.blocking.length > 0) return { ok: false, status: 400, message: checks.blocking[0]!.message };
  const note = input.note?.trim() || null;
  if (checks.mismatches.length > 0 && (!input.acknowledgeMismatches || !note || note.length < 10)) {
    return { ok: false, status: 400, message: "The numbers do not all agree. Fix them, or confirm the document prints them so and say why (at least 10 characters)." };
  }
  const invoiceDate = parseInvoiceDate(reading.invoiceDate)!;
  const money = computeMoney(reading);

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "InvoiceDocument" WHERE id = ${docId} FOR UPDATE`;
    const doc = await tx.invoiceDocument.findUnique({ where: { id: docId }, select: { id: true, status: true, originalFileName: true, extraction: true, isDemo: true } });
    if (!doc) return { ok: false as const, status: 404, message: "Document not found." };
    if (doc.status === "VERIFIED" || doc.status === "REJECTED") return { ok: false as const, status: 409, message: "This document has already been verified or rejected." };

    const customer = await tx.customer.findFirst({
      where: { sapCustomerCode: { equals: reading.customerCode!, mode: "insensitive" }, isDemo: doc.isDemo },
      select: { id: true, name: true, currencyCode: true, sapCustomerCode: true },
    });
    if (!customer) return { ok: false as const, status: 400, message: `Customer code ${reading.customerCode} is not in SalesFlow. Import it from the SAP customer master first.` };
    if (customer.currencyCode && customer.currencyCode !== reading.currency) {
      return { ok: false as const, status: 400, message: `${customer.name} (${customer.sapCustomerCode}) is billed in ${customer.currencyCode}, but this invoice is in ${reading.currency}. Check the customer code.` };
    }

    // Duplicates: the same fiscal invoice, or the same SAP invoice number for this customer already on record.
    if (reading.fiscalVerificationCode) {
      const dup = await tx.sapInvoice.findUnique({ where: { fiscalVerificationCode: reading.fiscalVerificationCode }, select: { sapDocNum: true } });
      if (dup) return { ok: false as const, status: 409, message: `This fiscal invoice is already recorded (${dup.sapDocNum}).` };
    }
    const sameNumber = await tx.sapInvoice.findFirst({
      where: { sapDocNum: { equals: reading.invoiceNumber!, mode: "insensitive" }, customerSapCode: { equals: customer.sapCustomerCode ?? reading.customerCode!, mode: "insensitive" }, source: { not: "SALESFLOW_RECORD" } },
      select: { id: true },
    });
    if (sameNumber) return { ok: false as const, status: 409, message: `SAP invoice ${reading.invoiceNumber} for ${customer.sapCustomerCode} is already recorded.` };

    let order: { id: string; reference: string; status: string; currency: string } | null = null;
    if (input.orderId) {
      order = await tx.customerOrder.findFirst({ where: { id: input.orderId, customerId: customer.id }, select: { id: true, reference: true, status: true, currency: true } });
      if (!order) return { ok: false as const, status: 400, message: "That order does not belong to this invoice's customer." };
      if (order.currency !== reading.currency) return { ok: false as const, status: 400, message: `That order is in ${order.currency}; the invoice is in ${reading.currency}.` };
      if (order.status === "CANCELLED" || order.status === "REJECTED") return { ok: false as const, status: 400, message: "That order is cancelled." };
    }

    // SalesFlow-typed records on the same order are replaced by the real SAP invoice, so quantities never count twice.
    const replaced: string[] = [];
    if (order) {
      const natives = await tx.sapInvoice.findMany({
        where: { source: "SALESFLOW_RECORD", isCancelledOrReversed: false, OR: [{ matchedOrderId: order.id }, { lines: { some: { matchedOrderId: order.id } } }] },
        select: { id: true, sapDocNum: true, deliveryRecord: { select: { id: true } }, _count: { select: { claims: true, creditNotes: true } } },
      });
      const blocked = natives.find((n) => n.deliveryRecord || n._count.claims > 0 || n._count.creditNotes > 0);
      if (blocked) {
        return { ok: false as const, status: 409, message: `This order's SalesFlow invoice record ${blocked.sapDocNum} already has a delivery outcome, claim or credit note, so it cannot be replaced. Verify this invoice without linking the order, and it will be reconciled by hand.` };
      }
      for (const n of natives) {
        await tx.sapInvoice.update({
          where: { id: n.id },
          data: { isCancelledOrReversed: true, documentStatusRaw: `Replaced by SAP invoice ${reading.invoiceNumber}`, reconciliationStatus: "CANCELLED_REVERSED" },
        });
        replaced.push(n.sapDocNum);
      }
    }

    const batch = await tx.sapInvoiceImportBatch.create({
      data: {
        originalFileName: doc.originalFileName,
        uploadedById: actor.id,
        columnMapping: { source: "DOCUMENT_UPLOAD", invoiceDocumentId: doc.id },
        totalRows: reading.lines.length,
        importedInvoiceCount: 1,
        importedLineCount: reading.lines.length,
        duplicateRowCount: 0,
        invalidRowCount: 0,
        isDemo: doc.isDemo,
      },
      select: { id: true },
    });

    const subtotal = reading.subTotal ?? money.net;
    const invoice = await tx.sapInvoice.create({
      data: {
        importBatchId: batch.id,
        sapDocNum: reading.invoiceNumber!,
        source: "DOCUMENT_UPLOAD",
        customerSapCode: customer.sapCustomerCode ?? reading.customerCode,
        customerName: reading.customerName,
        customerAddressRaw: reading.customerAddress,
        matchedCustomerId: customer.id,
        invoiceDate: new Date(`${invoiceDate}T00:00:00Z`),
        currencyCode: reading.currency,
        documentStatusRaw: reading.documentType,
        sapOrderReference: printedReference(reading),
        subtotal: subtotal === null ? null : new Prisma.Decimal(subtotal),
        taxTotal: reading.vatTotal === null ? null : new Prisma.Decimal(reading.vatTotal),
        discountTotal: reading.discountTotal === null ? null : new Prisma.Decimal(reading.discountTotal),
        total: new Prisma.Decimal(reading.total!),
        fiscalVerificationCode: reading.fiscalVerificationCode,
        invoiceDocumentId: doc.id,
        assignedOrderId: order?.id ?? null,
        verifiedById: actor.id,
        verifiedAt: new Date(),
        reconciliationNotes: note,
        rawSourceData: { source: "DOCUMENT_UPLOAD", invoiceDocumentId: doc.id, vendorInvoiceNumber: reading.vendorInvoiceNumber, pageCount: reading.pageCount } as Prisma.InputJsonValue,
        isDemo: doc.isDemo,
      },
      select: { id: true },
    });

    for (const [i, l] of reading.lines.entries()) {
      const m = money.lines[i]!;
      await tx.sapInvoiceLine.create({
        data: {
          sapInvoiceId: invoice.id,
          lineNumber: l.lineNumber ?? i + 1,
          sapItemCode: l.itemCode,
          sapItemDescription: l.description,
          quantityInvoiced: new Prisma.Decimal(l.quantity!),
          unitOfMeasure: l.unit,
          unitPrice: l.unitPrice === null ? null : new Prisma.Decimal(l.unitPrice),
          discount: l.discount === null ? null : new Prisma.Decimal(l.discount),
          // lineTotal keeps SAP's LineTotal meaning (before VAT), as the CSV importer stores it.
          lineTotal: new Prisma.Decimal(m.net),
          netAmount: new Prisma.Decimal(m.net),
          taxAmount: new Prisma.Decimal(m.tax),
          grossAmount: new Prisma.Decimal(m.gross),
          rawSourceData: l as unknown as Prisma.InputJsonValue,
          isDemo: doc.isDemo,
        },
      });
    }

    // Lines are matched only to the order the person chose. M58: that includes an order not yet sent or left in
    // picking, because comparison replaced picking.
    let matchedLines = 0;
    if (order && (COMPARABLE_STATUSES as readonly string[]).includes(order.status)) {
      matchedLines = (await runAutoMatchForInvoice(tx, invoice.id, actor.id, order.reference)).matchedCount;
    }
    await recomputeInvoiceHeaderStatus(tx, invoice.id);

    await tx.invoiceDocument.update({ where: { id: doc.id }, data: { status: "VERIFIED", reviewedById: actor.id, reviewedAt: new Date() } });

    const read = (doc.extraction as StoredExtraction | null)?.reading ?? null;
    await tx.auditEvent.create({
      data: {
        actorId: actor.id,
        action: "SAP_INVOICE_DOCUMENT_VERIFIED",
        entityType: "SapInvoice",
        entityId: invoice.id,
        beforeData: { invoiceDocumentId: doc.id, asRead: read } as unknown as Prisma.InputJsonValue,
        afterData: {
          asSaved: reading,
          changedFields: read ? changedFields(read, reading) : ["(typed by hand)"],
          customerId: customer.id,
          orderId: order?.id ?? null,
          mismatchesAcknowledged: checks.mismatches.map((m) => m.message),
          note,
          replacedSalesflowRecords: replaced,
          matchedLines,
        } as unknown as Prisma.InputJsonValue,
      },
    });
    return { ok: true as const, sapInvoiceId: invoice.id, matchedLines, replacedRecords: replaced };
  }, TRANSACTION_OPTIONS);
}

export async function rejectInvoiceDocument(docId: string, reasonRaw: string, actor: Actor): Promise<{ ok: true } | Fail> {
  if (!(await mayVerifyInvoices(actor))) return { ok: false, status: 403, message: "Only managers, administrators or users allowed to verify invoices can do this." };
  const reason = reasonRaw.trim();
  if (reason.length < 10) return { ok: false, status: 400, message: "Say why the document is rejected (at least 10 characters)." };
  return prisma.$transaction(async (tx) => {
    const changed = await tx.invoiceDocument.updateMany({
      where: { id: docId, status: { in: ["UPLOADED", "READ", "READ_FAILED"] } },
      data: { status: "REJECTED", rejectionReason: reason.slice(0, 500), reviewedById: actor.id, reviewedAt: new Date() },
    });
    if (changed.count === 0) return { ok: false as const, status: 409, message: "This document is already closed or does not exist." };
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "SAP_INVOICE_DOCUMENT_REJECTED", entityType: "InvoiceDocument", entityId: docId, afterData: { reason } } });
    return { ok: true as const };
  }, TRANSACTION_OPTIONS);
}

/** Which fields the person changed from what was read (for the audit record). */
export function changedFields(before: InvoiceReading, after: InvoiceReading): string[] {
  const out: string[] = [];
  const header = ["documentType", "invoiceNumber", "invoiceDate", "reference", "vendorInvoiceNumber", "customerCode", "customerName", "customerAddress", "currency", "subTotal", "discountTotal", "vatTotal", "total", "fiscalVerificationCode"] as const;
  for (const k of header) if ((before[k] ?? null) !== (after[k] ?? null)) out.push(k);
  const n = Math.max(before.lines.length, after.lines.length);
  for (let i = 0; i < n; i++) {
    const a = before.lines[i];
    const b = after.lines[i];
    if (!a) out.push(`lines[${i}] added`);
    else if (!b) out.push(`lines[${i}] removed`);
    else for (const k of ["itemCode", "description", "quantity", "unit", "unitPrice", "discount", "vat", "lineTotal"] as const) {
      const same = k === "quantity" || k === "unitPrice" || k === "discount" || k === "vat" || k === "lineTotal" ? toScaled(a[k]) === toScaled(b[k]) : (a[k] ?? null) === (b[k] ?? null);
      if (!same) out.push(`lines[${i}].${k}`);
    }
  }
  return out;
}

/** The reading to start the verify screen with: what was read, or an empty form when reading failed. */
export function startingReading(extraction: unknown): InvoiceReading {
  const r = (extraction as StoredExtraction | null)?.reading;
  const parsed = r ? invoiceReadingSchema.safeParse(r) : null;
  return parsed?.success ? parsed.data : emptyReading();
}

export { fromScaled };
