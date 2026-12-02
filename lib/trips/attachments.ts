import "server-only";
import { prisma } from "@/lib/prisma";
import { getStorageDriver } from "@/lib/storage";
import { validateUploadContent } from "@/lib/storage/content-sniff";
import { sanitizeFileName } from "@/lib/http";
import { hasTripCashPermission } from "@/lib/trips/rules";

/**
 * Milestone 17A -- trip receipts (fuel slips, toll tickets). Same storage
 * layer, size limit and content sniffing as invoice-claim attachments
 * (lib/invoice-claims/attachments.ts). Bytes are written before the database
 * row; a failed insert removes them again so no orphan file is left.
 */

export const MAX_TRIP_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export type UploadTripAttachmentResult = { ok: true; id: string } | { ok: false; status: number; message: string };

export async function uploadTripAttachment(
  tripId: string,
  settlementLineId: string | null,
  file: Buffer,
  originalFileName: string,
  claimedMimeType: string,
  uploadedById: string
): Promise<UploadTripAttachmentResult> {
  const actor = await prisma.user.findUnique({ where: { id: uploadedById }, select: { role: true, canManageTripCash: true, status: true } });
  if (!actor || actor.status !== "ACTIVE" || !hasTripCashPermission(actor)) {
    return { ok: false, status: 403, message: "Only a sales manager, an administrator or a user allowed to handle trip cash can attach receipts." };
  }
  const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { id: true, status: true, isDemo: true, settlement: { select: { id: true } } } });
  if (!trip) return { ok: false, status: 404, message: "Trip not found." };
  if (trip.status === "CANCELLED") return { ok: false, status: 409, message: "A cancelled trip takes no receipts." };
  if (settlementLineId) {
    const line = await prisma.tripSettlementLine.findUnique({ where: { id: settlementLineId }, select: { settlementId: true } });
    if (!line || !trip.settlement || line.settlementId !== trip.settlement.id) {
      return { ok: false, status: 400, message: "That settlement line is not on this trip." };
    }
  }
  if (file.length === 0) return { ok: false, status: 400, message: "The uploaded file is empty." };
  if (file.length > MAX_TRIP_ATTACHMENT_BYTES) return { ok: false, status: 413, message: "Attachment exceeds the 20 MB upload limit." };
  const sniff = validateUploadContent(file, claimedMimeType);
  if (!sniff.ok) return { ok: false, status: 415, message: sniff.message };

  const storage = getStorageDriver();
  const stored = await storage.put(file);
  const safeFileName = sanitizeFileName(originalFileName);
  try {
    const created = await prisma.$transaction(async (tx) => {
      const row = await tx.tripAttachment.create({
        data: { tripId, settlementLineId, originalFileName: safeFileName, storageKey: stored.storageKey, mimeType: sniff.resolvedMimeType, fileSize: BigInt(stored.fileSize), checksum: stored.checksum, uploadedById, isDemo: trip.isDemo },
        select: { id: true },
      });
      await tx.auditEvent.create({
        data: { actorId: uploadedById, action: "TRIP_ATTACHMENT_UPLOADED", entityType: "Trip", entityId: tripId, afterData: { attachmentId: row.id, settlementLineId, originalFileName: safeFileName, fileSize: stored.fileSize } },
      });
      return row;
    });
    return { ok: true, id: created.id };
  } catch (error) {
    await storage.delete(stored.storageKey).catch(() => undefined);
    throw error;
  }
}

export async function getTripAttachmentForDownload(id: string) {
  return prisma.tripAttachment.findUnique({ where: { id }, select: { id: true, storageKey: true, mimeType: true, fileSize: true, originalFileName: true } });
}
