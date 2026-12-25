import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createPoIntake } from "@/lib/po-intake";
import { matchProductDescription } from "@/lib/matching/product-matcher";
import { getStorageDriver } from "@/lib/storage";
import { validateUploadContent } from "@/lib/storage/content-sniff";
import type { ExtractionLine, ExtractionHeader } from "@/lib/extraction/schema";
import { MAX_DRAFT_LINES, ORDER_LIKE_CLASSIFICATIONS, parsePortalQuantity, PORTAL_UPLOAD_LIMIT, PORTAL_UPLOAD_MAX_BYTES, unitsAgree, type UploadLineReason } from "./core";
import { ORDERABLE, portalSystemUserId } from "./ordering";
import { portalRateLimit } from "./rate-limit";
import type { PortalPrincipal } from "./session";

/**
 * Milestone 55 -- a customer uploads their own PO (PDF, photo, Excel or CSV). The file goes through the SAME intake as
 * staff uploads (lib/po-intake.ts: type sniffing, storage, extraction, audit) and the SAME product matcher. Nothing is
 * guessed onto the order:
 *  - a line becomes a draft line only when the matcher is confident (a confirmed alias, or a clear fuzzy match), the
 *    product can be ordered, the quantity reads cleanly, and the unit written agrees with the product's unit;
 *  - every other line waits as "needs your choice" until the customer picks the product (or leaves the line out);
 *  - the draft cannot be submitted while any line waits.
 * The customer still reviews everything before submitting, and staff accept the order before picking (M54).
 *
 * A file read by the MOCK extraction provider (no AI key configured) is refused outside tests: its lines are a canned
 * fixture, not the customer's order.
 */

type Fail = { ok: false; status: number; message: string };
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const notFound: Fail = { ok: false, status: 404, message: "Not found." };
const MAX_OPEN_DRAFTS = 20;

export type UploadResult = { ok: true; draftId: string; added: number; needsChoice: number } | Fail;
export type UploadOptions = { mockFixtureKey?: string };

type Candidate = { productId: string; name: string; unit: string };

function headerDate(raw: string | null | undefined): Date | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function uploadPurchaseOrder(p: PortalPrincipal, file: { bytes: Buffer; fileName: string; mimeType: string }, options: UploadOptions = {}): Promise<UploadResult> {
  if (file.bytes.length === 0) return { ok: false, status: 400, message: "The file is empty." };
  if (file.bytes.length > PORTAL_UPLOAD_MAX_BYTES) return { ok: false, status: 413, message: "The file is larger than 15 MB." };
  const sniff = validateUploadContent(file.bytes, file.mimeType);
  if (!sniff.ok) return { ok: false, status: 415, message: "Upload a PDF, a photo (JPEG or PNG), an Excel file or a CSV." };
  const rate = await portalRateLimit(`upload:${p.accountId}`, PORTAL_UPLOAD_LIMIT.perAccount, PORTAL_UPLOAD_LIMIT.windowMs);
  if (!rate.allowed) return { ok: false, status: 429, message: "You have uploaded several files in the last hour. Please wait, or type the order instead." };
  if ((await prisma.portalDraft.count({ where: { accountId: p.accountId, submittedAt: null } })) >= MAX_OPEN_DRAFTS) {
    return { ok: false, status: 409, message: `You have ${MAX_OPEN_DRAFTS} unfinished orders. Submit or delete one first.` };
  }

  const systemUserId = await portalSystemUserId();
  const intake = await createPoIntake(
    { submission: "file", file: file.bytes, originalFileName: file.fileName, claimedMimeType: file.mimeType },
    systemUserId,
    process.env.NODE_ENV === "test" ? { mockFixtureKey: options.mockFixtureKey } : {},
  );
  if (!intake.ok) return { ok: false, status: intake.status, message: intake.status === 500 ? "The file could not be saved. Try again." : intake.message };
  const audit = (action: string, afterData: Prisma.InputJsonValue) =>
    prisma.auditEvent.create({ data: { actorId: null, action, entityType: "OrderDocument", entityId: intake.documentId, afterData: { portalAccountId: p.accountId, ...(afterData as object) } } });
  if (intake.extraction.outcome === "failed") {
    await audit("PORTAL_PO_UPLOAD_UNREADABLE", { reason: "extraction failed" });
    return { ok: false, status: 422, message: "We could not read this file. Try a clearer scan or photo, or type the order." };
  }
  const run = await prisma.extractionRun.findUniqueOrThrow({ where: { id: intake.extraction.extractionRunId }, select: { provider: true, extractedHeader: true, extractedLines: true } });
  if (run.provider === "MOCK" && process.env.NODE_ENV !== "test") {
    await audit("PORTAL_PO_UPLOAD_UNREADABLE", { reason: "no document reader configured" });
    return { ok: false, status: 503, message: "Reading scanned files is not switched on yet. Upload an Excel or CSV file, or type the order." };
  }
  if (!intake.classification || !ORDER_LIKE_CLASSIFICATIONS.has(intake.classification)) {
    await audit("PORTAL_PO_UPLOAD_UNREADABLE", { reason: `classified as ${intake.classification ?? "unknown"}` });
    return { ok: false, status: 422, message: "This file does not look like an order. Upload your purchase order, or type the order." };
  }
  const header = (run.extractedHeader ?? {}) as Partial<ExtractionHeader>;
  const extracted = ((run.extractedLines ?? []) as ExtractionLine[]).slice(0, MAX_DRAFT_LINES);
  if (extracted.length === 0) {
    await audit("PORTAL_PO_UPLOAD_UNREADABLE", { reason: "no lines" });
    return { ok: false, status: 422, message: "We found no order lines in this file. Type the order instead." };
  }

  // Match every line with the staff matcher (customer-scoped aliases included), then decide line by line.
  const matches = await Promise.all(extracted.map((l) => matchProductDescription(l.originalDescription, p.customerId)));
  const productIds = [...new Set(matches.flatMap((m) => [m.matchedProductId, ...m.candidates.map((c) => c.productId)]).filter((x): x is string => Boolean(x)))];
  const orderable = new Map(
    (await prisma.product.findMany({ where: { ...ORDERABLE, id: { in: productIds } }, select: { id: true, itemName: true, unitOfMeasure: true } })).map((x) => [x.id, { name: x.itemName, unit: x.unitOfMeasure! }]),
  );

  const lines: { productId: string; quantity: string }[] = [];
  const pending: { lineNumber: number; originalDescription: string; extractedQuantity: string | null; extractedUnit: string | null; suggestedProductId: string | null; candidates: Candidate[]; reason: UploadLineReason }[] = [];
  extracted.forEach((l, i) => {
    const m = matches[i]!;
    const candidates = m.candidates.filter((c) => orderable.has(c.productId)).map((c) => ({ productId: c.productId, name: orderable.get(c.productId)!.name, unit: orderable.get(c.productId)!.unit }));
    const chosen = m.matchedProductId && orderable.has(m.matchedProductId) ? m.matchedProductId : null;
    const qty = l.extractedQuantity === null ? null : parsePortalQuantity(l.extractedQuantity);
    let reason: UploadLineReason | null = null;
    if (!chosen) reason = candidates.length ? "UNSURE_MATCH" : "NO_MATCH";
    else if (!qty) reason = "QUANTITY";
    else if (!unitsAgree(l.extractedUnit, orderable.get(chosen)!.unit)) reason = "UNIT";
    else if (lines.some((x) => x.productId === chosen)) reason = "DUPLICATE";
    if (reason === null) lines.push({ productId: chosen!, quantity: qty! });
    else pending.push({ lineNumber: l.lineNumber, originalDescription: l.originalDescription.slice(0, 500), extractedQuantity: l.extractedQuantity, extractedUnit: l.extractedUnit, suggestedProductId: chosen ?? candidates[0]?.productId ?? null, candidates: candidates.slice(0, 5), reason });
  });

  const draft = await prisma.$transaction(async (tx) => {
    const d = await tx.portalDraft.create({
      data: {
        accountId: p.accountId,
        customerId: p.customerId,
        sourceDocumentId: intake.documentId,
        customerPoReference: header.customerPoNumber?.trim().slice(0, 100) || null,
        requestedDeliveryDate: headerDate(header.requestedDeliveryDate),
        lines: { create: lines.map((x, i) => ({ productId: x.productId, quantity: x.quantity, position: i })) },
        uploadLines: { create: pending.map((x) => ({ ...x, candidates: x.candidates as Prisma.InputJsonValue })) },
      },
      select: { id: true },
    });
    await tx.auditEvent.create({
      data: { actorId: null, action: "PORTAL_PO_UPLOADED", entityType: "PortalDraft", entityId: d.id, afterData: { portalAccountId: p.accountId, documentId: intake.documentId, linesRead: extracted.length, added: lines.length, needsChoice: pending.length } },
    });
    return d;
  });
  return { ok: true, draftId: draft.id, added: lines.length, needsChoice: pending.length };
}

/**
 * The customer settles one line from their file: picks a product (and quantity), or leaves the line out. Picking a
 * product already on the draft adds the quantity to that line, as the screen says.
 */
export async function resolveUploadLine(p: PortalPrincipal, draftId: string, uploadLineId: string, action: { drop: true } | { productId: string; quantity: string | number }): Promise<{ ok: true } | Fail> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "PortalDraft" WHERE "id" = ${draftId} FOR UPDATE`;
    const draft = await tx.portalDraft.findFirst({ where: { id: draftId, accountId: p.accountId }, select: { submittedAt: true, lines: { select: { id: true, productId: true, quantity: true, position: true } } } });
    if (!draft) return notFound;
    if (draft.submittedAt) return { ok: false as const, status: 409, message: "This order has already been submitted." };
    const line = await tx.portalUploadLine.findFirst({ where: { id: uploadLineId, draftId }, select: { resolvedAt: true } });
    if (!line) return notFound;
    if (line.resolvedAt) return { ok: false as const, status: 409, message: "This line has already been settled. Reload the page." };
    const now = new Date();
    if ("drop" in action) {
      await tx.portalUploadLine.update({ where: { id: uploadLineId }, data: { resolvedAt: now, resolution: "DROPPED" } });
      return { ok: true as const };
    }
    const qty = parsePortalQuantity(action.quantity);
    if (!qty) return { ok: false as const, status: 400, message: "Enter a quantity above zero (up to 4 decimals)." };
    const product = await tx.product.findFirst({ where: { ...ORDERABLE, id: action.productId }, select: { id: true } });
    if (!product) return { ok: false as const, status: 400, message: "Choose a product that can be ordered." };
    const existing = draft.lines.find((l) => l.productId === product.id);
    if (existing) {
      const sum = D(existing.quantity).plus(qty);
      if (sum.greaterThanOrEqualTo(1_000_000)) return { ok: false as const, status: 400, message: "That quantity is too large." };
      await tx.portalDraftLine.update({ where: { id: existing.id }, data: { quantity: sum.toString() } });
    } else {
      if (draft.lines.length >= MAX_DRAFT_LINES) return { ok: false as const, status: 400, message: `An order can have at most ${MAX_DRAFT_LINES} lines.` };
      await tx.portalDraftLine.create({ data: { draftId, productId: product.id, quantity: qty, position: Math.max(-1, ...draft.lines.map((l) => l.position)) + 1 } });
    }
    await tx.portalUploadLine.update({ where: { id: uploadLineId }, data: { resolvedAt: now, resolution: "RESOLVED" } });
    await tx.portalDraft.update({ where: { id: draftId }, data: { updatedAt: now } });
    return { ok: true as const };
  });
}

/**
 * The customer's own uploaded file, for download. Only through a draft of this login; streamed by the route with
 * attachment disposition and nosniff, never by a public URL.
 */
export async function portalDocumentFor(p: PortalPrincipal, documentId: string): Promise<{ bytes: Buffer; fileName: string; mimeType: string } | null> {
  const d = await prisma.portalDraft.findFirst({ where: { sourceDocumentId: documentId, accountId: p.accountId }, select: { sourceDocument: { select: { storageKey: true, originalFileName: true, mimeType: true } } } });
  if (!d?.sourceDocument) return null;
  const bytes = await getStorageDriver().get(d.sourceDocument.storageKey);
  if (!bytes) return null;
  return { bytes, fileName: d.sourceDocument.originalFileName, mimeType: d.sourceDocument.mimeType };
}
