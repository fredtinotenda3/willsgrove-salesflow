import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { analysePo } from "@/lib/po-parse/analyse";
import { resolveLines } from "@/lib/po-parse/resolve";
import { sellingUnitFromName } from "@/lib/po-parse/units";
import { getStorageDriver } from "@/lib/storage";
import { sniffContentType, validateUploadContent, type SniffedType } from "@/lib/storage/content-sniff";
import { sanitizeFileName } from "@/lib/http";
import { MAX_DRAFT_LINES, parsePortalQuantity, PORTAL_UPLOAD_LIMIT, PORTAL_UPLOAD_MAX_BYTES, unitsAgree, type UploadLineReason } from "./core";
import { harareToday, ORDERABLE, portalSystemUserId, sellUnit, type NewDraftLine } from "./ordering";
import { portalRateLimit } from "./rate-limit";
import type { PortalPrincipal } from "./session";

/**
 * Milestone 55, reworked in M56 -- a customer uploads their own PO (PDF, Excel, CSV, or a photo). It is read by the
 * SAME reader as the staff New order page (lib/po-parse: PDF text layer, spreadsheets and text without AI; photos and
 * scans through the vision model when its key is configured) and matched by the same resolver, with this customer's
 * learned wording first. M55 used the older PO-intake extraction here, which needs the vision model even for a text
 * PDF -- so a TM purchase order that the New order page read correctly was refused in the portal.
 *
 * Each line keeps the customer's own wording, quantity, unit (the unit written on the PO, or the selling unit at the
 * end of its description) and price; the product is always a SAP item, never the customer's item code. A line goes
 * straight onto the draft only when the match is confident, the quantity reads cleanly and the PO's unit agrees with
 * the product's unit; every other line waits for the customer. Nothing is guessed. The file itself is stored and
 * attached to the order on submission, as staff uploads are.
 */

type Fail = { ok: false; status: number; message: string };
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const notFound: Fail = { ok: false, status: 404, message: "Not found." };
const MAX_OPEN_DRAFTS = 20;

export type UploadResult = { ok: true; draftId: string; added: number; needsChoice: number } | Fail;

type Candidate = { productId: string; name: string; unit: string };

const CHANNEL: Partial<Record<SniffedType, "PDF" | "IMAGE" | "EXCEL" | "CSV">> = { pdf: "PDF", jpeg: "IMAGE", png: "IMAGE", "zip-based": "EXCEL", text: "CSV" };

function readFailure(code: string, message: string): Fail {
  if (code === "NEEDS_VISION_KEY") return { ok: false, status: 422, message: "This file is a photo or a scanned page, and reading scans is not switched on yet. Upload the PDF printed from your system, an Excel or CSV file, or type the order." };
  if (code === "UNSUPPORTED") return { ok: false, status: 415, message };
  return { ok: false, status: 422, message: code === "NO_LINES" ? "We found no order lines in this file. Check it is your purchase order, or type the order." : message };
}

export async function uploadPurchaseOrder(p: PortalPrincipal, file: { bytes: Buffer; fileName: string; mimeType: string }): Promise<UploadResult> {
  if (file.bytes.length === 0) return { ok: false, status: 400, message: "The file is empty." };
  if (file.bytes.length > PORTAL_UPLOAD_MAX_BYTES) return { ok: false, status: 413, message: "The file is larger than 15 MB." };
  const sniffed = sniffContentType(file.bytes);
  const channel = CHANNEL[sniffed];
  if (!channel || !validateUploadContent(file.bytes, file.mimeType).ok) return { ok: false, status: 415, message: "Upload a PDF, an Excel file (.xlsx), a CSV, or a photo (JPEG or PNG)." };
  const rate = await portalRateLimit(`upload:${p.accountId}`, PORTAL_UPLOAD_LIMIT.perAccount, PORTAL_UPLOAD_LIMIT.windowMs);
  if (!rate.allowed) return { ok: false, status: 429, message: "You have uploaded several files in the last hour. Please wait, or type the order instead." };
  if ((await prisma.portalDraft.count({ where: { accountId: p.accountId, submittedAt: null } })) >= MAX_OPEN_DRAFTS) {
    return { ok: false, status: 409, message: `You have ${MAX_OPEN_DRAFTS} unfinished orders. Submit or delete one first.` };
  }

  const fileName = sanitizeFileName(file.fileName || "purchase-order");
  const analysed = await analysePo({ file: { buffer: file.bytes, name: fileName, claimedMime: file.mimeType } });
  if (!analysed.ok) return readFailure(analysed.code, analysed.message);
  const { header, lines: parsed } = analysed.output;
  if (parsed.length === 0) return readFailure("NO_LINES", "");
  const resolved = await resolveLines(parsed.slice(0, MAX_DRAFT_LINES), p.customerId);

  // Only real, active SAP products may be ordered; suggestions are filtered the same way.
  const ids = [...new Set(resolved.flatMap((r) => [r.matched?.id, ...r.suggestions.map((x) => x.id)]).filter((x): x is string => Boolean(x)))];
  const orderable = new Map(
    (await prisma.product.findMany({ where: { ...ORDERABLE, id: { in: ids } }, select: { id: true, itemName: true, unitOfMeasure: true, category: true } })).map((x) => [x.id, { name: x.itemName, unit: sellUnit(x) }]),
  );

  const lines: NewDraftLine[] = [];
  const pending: { lineNumber: number; originalDescription: string; extractedQuantity: string | null; extractedUnit: string | null; customerUnitPrice: string | null; suggestedProductId: string | null; candidates: Candidate[]; reason: UploadLineReason }[] = [];
  for (const r of resolved) {
    const description = (r.description || r.rawText).replace(/\s+/g, " ").trim().slice(0, 500);
    const stated = r.unit ?? sellingUnitFromName(r.description);
    const candidates = r.suggestions.filter((x) => orderable.has(x.id)).map((x) => ({ productId: x.id, name: orderable.get(x.id)!.name, unit: orderable.get(x.id)!.unit }));
    const chosen = r.matched && orderable.has(r.matched.id) ? r.matched.id : null;
    const qty = r.measureOnly || r.quantity === null ? null : parsePortalQuantity(r.quantity);
    const productUnit = chosen ? orderable.get(chosen)!.unit : "";
    const price = r.unitPrice && /^\d{1,10}(\.\d{1,4})?$/.test(r.unitPrice) ? r.unitPrice : null;
    let reason: UploadLineReason | null = null;
    if (!chosen) reason = candidates.length ? "UNSURE_MATCH" : "NO_MATCH";
    else if (!qty) reason = "QUANTITY";
    else if (stated && productUnit && !unitsAgree(stated, productUnit)) reason = "UNIT";
    else if (!stated && !productUnit) reason = "UNIT";
    else if (lines.some((x) => x.productId === chosen)) reason = "DUPLICATE";
    if (reason === null) lines.push({ productId: chosen!, quantity: qty!, unitCode: (stated ?? productUnit).toUpperCase(), customerDescription: description, customerUnitPrice: price });
    else pending.push({ lineNumber: r.lineNumber, originalDescription: description, extractedQuantity: r.quantity, extractedUnit: stated, customerUnitPrice: price, suggestedProductId: chosen ?? candidates[0]?.productId ?? null, candidates: candidates.slice(0, 5), reason });
  }

  // Store the file exactly as received (private storage, checksum), then make the draft in one transaction.
  const storage = getStorageDriver();
  const stored = await storage.put(file.bytes);
  const systemUserId = await portalSystemUserId();
  try {
    const draft = await prisma.$transaction(async (tx) => {
      const doc = await tx.orderDocument.create({
        data: { uploadedById: systemUserId, documentType: "CUSTOMER_PO", originalFileName: fileName, storageKey: stored.storageKey, mimeType: file.mimeType || "application/octet-stream", fileSize: BigInt(stored.fileSize), checksum: stored.checksum, sourceChannel: channel, status: "EXTRACTED" },
        select: { id: true },
      });
      const d = await tx.portalDraft.create({
        data: {
          accountId: p.accountId,
          customerId: p.customerId,
          sourceDocumentId: doc.id,
          customerPoReference: header.poNumber?.trim().slice(0, 100) || null,
          requestedDeliveryDate: header.requestedDeliveryDate && header.requestedDeliveryDate >= harareToday() ? new Date(`${header.requestedDeliveryDate}T00:00:00Z`) : null,
          deliveryAddress: header.deliveryAddress?.trim().slice(0, 500) || null,
          lines: { create: lines.map((x, i) => ({ productId: x.productId, quantity: x.quantity, position: i, unitCode: x.unitCode ?? null, customerDescription: x.customerDescription ?? null, customerUnitPrice: x.customerUnitPrice ?? null })) },
          uploadLines: { create: pending.map((x) => ({ ...x, candidates: x.candidates as Prisma.InputJsonValue })) },
        },
        select: { id: true },
      });
      await tx.auditEvent.create({
        data: { actorId: null, action: "PORTAL_PO_UPLOADED", entityType: "PortalDraft", entityId: d.id, afterData: { portalAccountId: p.accountId, documentId: doc.id, reader: analysed.source, linesRead: resolved.length, added: lines.length, needsChoice: pending.length } },
      });
      return d;
    });
    return { ok: true, draftId: draft.id, added: lines.length, needsChoice: pending.length };
  } catch (error) {
    await storage.delete(stored.storageKey).catch(() => {});
    throw error;
  }
}

/**
 * The customer settles one line from their file: picks a product (and quantity), or leaves the line out. Picking a
 * product already on the draft adds the quantity to that line, as the screen says.
 */
export async function resolveUploadLine(p: PortalPrincipal, draftId: string, uploadLineId: string, action: { drop: true } | { productId: string; quantity: string | number; unit?: string | null }): Promise<{ ok: true } | Fail> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "PortalDraft" WHERE "id" = ${draftId} FOR UPDATE`;
    const draft = await tx.portalDraft.findFirst({ where: { id: draftId, accountId: p.accountId }, select: { submittedAt: true, lines: { select: { id: true, productId: true, quantity: true, position: true } } } });
    if (!draft) return notFound;
    if (draft.submittedAt) return { ok: false as const, status: 409, message: "This order has already been submitted." };
    const line = await tx.portalUploadLine.findFirst({ where: { id: uploadLineId, draftId }, select: { resolvedAt: true, originalDescription: true, extractedUnit: true, customerUnitPrice: true } });
    if (!line) return notFound;
    if (line.resolvedAt) return { ok: false as const, status: 409, message: "This line has already been settled. Reload the page." };
    const now = new Date();
    if ("drop" in action) {
      await tx.portalUploadLine.update({ where: { id: uploadLineId }, data: { resolvedAt: now, resolution: "DROPPED" } });
      return { ok: true as const };
    }
    const qty = parsePortalQuantity(action.quantity);
    if (!qty) return { ok: false as const, status: 400, message: "Enter a quantity above zero (up to 4 decimals)." };
    const product = await tx.product.findFirst({ where: { ...ORDERABLE, id: action.productId }, select: { id: true, itemName: true, unitOfMeasure: true, category: true } });
    if (!product) return { ok: false as const, status: 400, message: "Choose a product that can be ordered." };
    // The unit: what the customer chose here, else the PO's own unit, else the product's selling unit.
    const unitRaw = (typeof action.unit === "string" && action.unit.trim() ? action.unit : line.extractedUnit ?? sellUnit(product)).trim().toUpperCase();
    if (!unitRaw || !/^[A-Z][A-Z/. -]{0,19}$/.test(unitRaw)) return { ok: false as const, status: 400, message: "Enter the unit (for example KG, PNT, EA)." };
    const existing = draft.lines.find((l) => l.productId === product.id);
    if (existing) {
      const sum = D(existing.quantity).plus(qty);
      if (sum.greaterThanOrEqualTo(1_000_000)) return { ok: false as const, status: 400, message: "That quantity is too large." };
      await tx.portalDraftLine.update({ where: { id: existing.id }, data: { quantity: sum.toString() } });
    } else {
      if (draft.lines.length >= MAX_DRAFT_LINES) return { ok: false as const, status: 400, message: `An order can have at most ${MAX_DRAFT_LINES} lines.` };
      await tx.portalDraftLine.create({
        data: {
          draftId,
          productId: product.id,
          quantity: qty,
          position: Math.max(-1, ...draft.lines.map((l) => l.position)) + 1,
          unitCode: unitRaw,
          customerDescription: line.originalDescription,
          customerUnitPrice: line.customerUnitPrice && /^\d{1,10}(\.\d{1,4})?$/.test(line.customerUnitPrice) ? line.customerUnitPrice : null,
        },
      });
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
