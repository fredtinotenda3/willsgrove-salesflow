import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { checkWrittenOff, dispositionState, type DispositionState, type RecordDispositionInput } from "@/lib/contribution/disposition";

/**
 * Milestone 19C -- record what happened to rejected goods, after (or right
 * after) the delivery is recorded. A delivery outcome is a one-time record,
 * so this is a separate, auditable step on the delivery line rather than a
 * change to it: the accepted and rejected quantities are never touched.
 *
 * writtenOffQuantity is the part thrown away (0..rejected). Re-recording is a
 * correction and is allowed; the audit event keeps the value it replaced.
 */

export type DispositionLineView = {
  deliveryLineId: string;
  lineNumber: number;
  description: string;
  unit: string;
  rejectedQuantity: string;
  writtenOffQuantity: string | null;
  state: DispositionState;
  recordedAt: string | null;
  note: string | null;
};

export type DispositionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; message: string };

async function loadDelivery(db: Pick<typeof prisma, "dispatchRecord">, orderId: string, dispatchId: string) {
  return db.dispatchRecord.findFirst({
    where: { id: dispatchId, orderId },
    select: {
      id: true,
      status: true,
      deliveryRecord: {
        select: {
          id: true,
          lines: {
            select: {
              id: true,
              rejectedQuantity: true,
              writtenOffQuantity: true,
              dispositionRecordedAt: true,
              dispositionNote: true,
              dispatchLine: { select: { orderLine: { select: { lineNumber: true, originalProductDescription: true, requestedUnitCode: true } } } },
            },
          },
        },
      },
    },
  });
}

export async function getDispositionLines(orderId: string, dispatchId: string): Promise<DispositionResult<{ lines: DispositionLineView[] }>> {
  const dispatch = await loadDelivery(prisma, orderId, dispatchId);
  if (!dispatch) return { ok: false, status: 404, message: "Dispatch not found." };
  if (!dispatch.deliveryRecord) return { ok: true, lines: [] };
  const lines = dispatch.deliveryRecord.lines
    .filter((l) => l.rejectedQuantity.greaterThan(0))
    .map((l) => ({
      deliveryLineId: l.id,
      lineNumber: l.dispatchLine.orderLine.lineNumber,
      description: l.dispatchLine.orderLine.originalProductDescription,
      unit: l.dispatchLine.orderLine.requestedUnitCode,
      rejectedQuantity: l.rejectedQuantity.toFixed(4),
      writtenOffQuantity: l.writtenOffQuantity ? l.writtenOffQuantity.toFixed(4) : null,
      state: dispositionState({ rejectedQuantity: l.rejectedQuantity, recorded: l.dispositionRecordedAt !== null, writtenOffQuantity: l.writtenOffQuantity }),
      recordedAt: l.dispositionRecordedAt?.toISOString() ?? null,
      note: l.dispositionNote,
    }))
    .sort((a, b) => a.lineNumber - b.lineNumber);
  return { ok: true, lines };
}

export async function recordDisposition(orderId: string, dispatchId: string, actorId: string, input: RecordDispositionInput): Promise<DispositionResult<{ recorded: number }>> {
  const ids = input.lines.map((l) => l.deliveryLineId);
  if (new Set(ids).size !== ids.length) return { ok: false, status: 400, message: "Each line can appear only once." };
  return prisma.$transaction(async (tx) => {
    const dispatch = await loadDelivery(tx, orderId, dispatchId);
    if (!dispatch) return { ok: false as const, status: 404, message: "Dispatch not found." };
    if (!dispatch.deliveryRecord) return { ok: false as const, status: 409, message: "Record the delivery outcome first; rejected goods exist only after it." };
    const byId = new Map(dispatch.deliveryRecord.lines.map((l) => [l.id, l]));
    for (const line of input.lines) {
      const current = byId.get(line.deliveryLineId);
      if (!current) return { ok: false as const, status: 400, message: "A line does not belong to this delivery." };
      const check = checkWrittenOff(current.rejectedQuantity, line.writtenOffQuantity);
      if (!check.ok) return { ok: false as const, status: 400, message: check.message };
    }
    const now = new Date();
    for (const line of input.lines) {
      const before = byId.get(line.deliveryLineId)!;
      await tx.deliveryLine.update({
        where: { id: line.deliveryLineId },
        data: { writtenOffQuantity: new Prisma.Decimal(line.writtenOffQuantity), dispositionRecordedAt: now, dispositionRecordedById: actorId, dispositionNote: input.note ?? null },
      });
      await tx.auditEvent.create({
        data: {
          actorId,
          action: "DELIVERY_DISPOSITION_RECORDED",
          entityType: "DeliveryLine",
          entityId: line.deliveryLineId,
          beforeData: { writtenOffQuantity: before.writtenOffQuantity?.toFixed(4) ?? null, recorded: before.dispositionRecordedAt !== null },
          afterData: { orderId, dispatchId, rejectedQuantity: before.rejectedQuantity.toFixed(4), writtenOffQuantity: new Prisma.Decimal(line.writtenOffQuantity).toFixed(4), note: input.note ?? null },
        },
      });
    }
    return { ok: true as const, recorded: input.lines.length };
  }, TRANSACTION_OPTIONS);
}
