import { Prisma } from "@prisma/client";
import { z } from "zod";

/**
 * Milestone 19C -- what happened to rejected goods (pure).
 *
 * Produce that is still good is resold or returned to stock: no cost impact.
 * Produce that is not okay is thrown away: written-off quantity x unit cost
 * becomes a write-off line in the trip result. Until staff record which
 * happened, the goods are treated as back in stock and flagged
 * "disposition not recorded".
 *
 * The recording is a quantity: how much of the rejected quantity was thrown
 * away (0 = all of it was resold or went back to stock; the whole rejected
 * quantity = all of it was thrown away). The rest is, by definition, the
 * part that was resold or returned.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const QTY = /^\d{1,14}(\.\d{1,4})?$/;

export const dispositionLineSchema = z.object({
  deliveryLineId: z.string().min(1),
  writtenOffQuantity: z.string().trim().regex(QTY, "Enter a quantity such as 0, 2 or 1.5."),
});

export const recordDispositionSchema = z.object({
  lines: z.array(dispositionLineSchema).min(1, "Record at least one line.").max(200),
  note: z.string().trim().max(1000).optional(),
});
export type RecordDispositionInput = z.infer<typeof recordDispositionSchema>;

/** Checks one line: the written-off quantity must lie between 0 and the rejected quantity. */
export function checkWrittenOff(rejectedQuantity: Prisma.Decimal.Value, writtenOffQuantity: string): { ok: true } | { ok: false; message: string } {
  if (!QTY.test(writtenOffQuantity)) return { ok: false, message: "Enter the written-off quantity as a number, e.g. 0 or 2.5." };
  const rejected = D(rejectedQuantity);
  if (rejected.lessThanOrEqualTo(0)) return { ok: false, message: "This line had nothing rejected, so there is nothing to record." };
  if (D(writtenOffQuantity).greaterThan(rejected)) return { ok: false, message: `Written off (${writtenOffQuantity}) cannot be more than the rejected quantity (${rejected.toFixed(4).replace(/\.?0+$/, "")}).` };
  return { ok: true };
}

export type DispositionState = "NOT_REQUIRED" | "NOT_RECORDED" | "ALL_RESTOCKED" | "PART_WRITTEN_OFF" | "ALL_WRITTEN_OFF";

export function dispositionState(line: { rejectedQuantity: Prisma.Decimal.Value; recorded: boolean; writtenOffQuantity: Prisma.Decimal.Value | null }): DispositionState {
  const rejected = D(line.rejectedQuantity);
  if (rejected.lessThanOrEqualTo(0)) return "NOT_REQUIRED";
  if (!line.recorded) return "NOT_RECORDED";
  const off = D(line.writtenOffQuantity ?? 0);
  if (off.isZero()) return "ALL_RESTOCKED";
  return off.greaterThanOrEqualTo(rejected) ? "ALL_WRITTEN_OFF" : "PART_WRITTEN_OFF";
}

export const DISPOSITION_LABELS: Record<DispositionState, string> = {
  NOT_REQUIRED: "Nothing rejected",
  NOT_RECORDED: "Disposition not recorded (treated as back in stock)",
  ALL_RESTOCKED: "Resold or returned to stock",
  PART_WRITTEN_OFF: "Partly thrown away",
  ALL_WRITTEN_OFF: "Thrown away",
};
