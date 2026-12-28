import "server-only";
import { prisma } from "@/lib/prisma";
import { recordDelivery } from "@/lib/fulfilment/delivery";
import { queueDeliveryOutcomeMessage } from "@/lib/communications/send";
import { tryCloseTrips } from "@/lib/trips/auto-close";
import type { TripResult } from "@/lib/trips/service";

/**
 * One click for the common case: the truck delivered everything. Records, for every dispatch on a DEPARTED trip that
 * has no delivery outcome yet, a delivery with every line accepted in full and nothing rejected -- through the same
 * recordDelivery() the per-order dispatch page uses, so every rule, claim and audit entry is identical. Anything that
 * was NOT delivered in full (a rejection, a short delivery) is still recorded one order at a time on its dispatch page,
 * before this is used.
 */
export async function markTripDeliveredInFull(tripId: string, actorId: string): Promise<TripResult<{ recorded: number; failed: { order: string; message: string }[] }>> {
  const trip = await prisma.trip.findUnique({ where: { id: tripId }, select: { status: true } });
  if (!trip) return { ok: false, status: 404, message: "Trip not found." };
  if (trip.status !== "DEPARTED") return { ok: false, status: 409, message: "Delivery outcomes can only be recorded while the trip is on the road." };

  const open = await prisma.dispatchRecord.findMany({
    where: { tripId, status: "DEPARTED", deliveryRecord: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, order: { select: { reference: true } }, lines: { select: { id: true, dispatchedQuantity: true } } },
  });
  if (open.length === 0) return { ok: false, status: 409, message: "Every delivery outcome on this trip is already recorded." };

  let recorded = 0;
  const failed: { order: string; message: string }[] = [];
  for (const dispatch of open) {
    const result = await recordDelivery(
      dispatch.id,
      actorId,
      {
        lines: dispatch.lines.map((line) => ({ dispatchLineId: line.id, acceptedQuantity: line.dispatchedQuantity.toString(), rejectedQuantity: "0" })),
        notes: "Recorded in one step for the whole trip: delivered in full.",
      },
      {}
    );
    if (!result.ok) {
      failed.push({ order: dispatch.order.reference, message: result.message });
      continue;
    }
    recorded += 1;
    try {
      await queueDeliveryOutcomeMessage(result.deliveryRecordId, actorId);
    } catch (error) {
      console.error(`Failed to queue delivery-outcome message for delivery ${result.deliveryRecordId}:`, error);
    }
  }
  // Milestone 68: with these recorded, a trip whose other customers confirmed in the portal may be complete.
  if (recorded > 0) await tryCloseTrips([tripId], actorId);
  return { ok: true, recorded, failed };
}
