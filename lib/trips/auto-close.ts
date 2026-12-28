import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { getSettingValues } from "@/lib/admin/settings-store";
import { createNotificationForRoles } from "@/lib/notifications/create";
import { portalSystemUserId } from "@/lib/portal/ordering";
import { computeCashPosition, deriveAdvanceState } from "@/lib/trips/cash";

/**
 * Milestone 68 -- a trip closes itself once its customers have confirmed their deliveries.
 *
 * It runs after a customer's confirmation, after staff record a delivery, and after a claim is decided; it acts only
 * when at least one delivery of the trip was confirmed by the customer. When every order on the trip has a delivery
 * outcome the trip is recorded as returned, and, if nothing is outstanding, as settled.
 *
 * What it never does: invent spend. No customer can say what the driver paid for fuel, so the settlement is stored
 * without lines. The existing rule (M33) then takes the cash given as the trip cost and labels it provisional, and the
 * trip page keeps asking for the real spend, which is entered as a settlement correction. Cash without an accounting
 * is therefore still visible after the trip closes.
 *
 * What holds a trip open: an undecided claim on it, a cash advance waiting for approval, or a trip setting that asks a
 * person for something (odometer, receipts). Managers are told once, with the reason. No money is moved and no
 * invoice is marked paid.
 */
export type TripCloseResult =
  | { state: "NOT_APPLICABLE" }
  | { state: "WAITING"; deliveriesLeft: number }
  | { state: "HELD"; reason: string }
  | { state: "SETTLED" };

/** For the trip a claim is settled once it is decided; a credit note that follows is not part of the trip. */
const DECIDED = ["APPROVED", "PARTIALLY_RESOLVED", "RESOLVED", "REJECTED", "CLOSED"] as const;

export async function closeTripAfterCustomerConfirmation(tripId: string, triggeredById: string): Promise<TripCloseResult> {
  const settings = await getSettingValues();
  if (settings["trips.closeOnCustomerConfirmation"] === 0) return { state: "NOT_APPLICABLE" };
  // The system settles, never the person whose click came last: that person may have issued the cash (separation of duties).
  const actorId = await portalSystemUserId();
  return prisma.$transaction(async (tx): Promise<TripCloseResult> => {
    await tx.$queryRaw`SELECT "id" FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
    const trip = await tx.trip.findUnique({
      where: { id: tripId },
      select: {
        id: true, reference: true, status: true, isDemo: true, odometerStartKm: true,
        dispatchRecords: { where: { status: { not: "CANCELLED" } }, select: { orderId: true, status: true, deliveryRecord: { select: { confirmedByCustomerAt: true } } } },
        cashAdvances: { where: { voidedAt: null }, select: { currency: true, amount: true, approvalRequestId: true, voidedAt: true } },
      },
    });
    if (!trip || (trip.status !== "DEPARTED" && trip.status !== "COMPLETED")) return { state: "NOT_APPLICABLE" };
    if (!trip.dispatchRecords.some((d) => d.deliveryRecord?.confirmedByCustomerAt)) return { state: "NOT_APPLICABLE" };
    const left = trip.dispatchRecords.filter((d) => d.status !== "DELIVERED" || !d.deliveryRecord).length;
    if (left > 0) return { state: "WAITING", deliveriesLeft: left };

    if (trip.status === "DEPARTED") {
      if (settings["trips.requireOdometer"] === 1) return held(tx, trip, "record the return with its odometer reading");
      await tx.trip.update({ where: { id: tripId }, data: { status: "COMPLETED", returnedAt: new Date(), returnedById: actorId } });
      await tx.auditEvent.create({ data: { actorId, action: "TRIP_RETURNED", entityType: "Trip", entityId: tripId, afterData: { automatic: true, triggeredById, because: "every delivery on the trip is confirmed" } } });
    }

    const claims = await tx.invoiceClaim.count({
      where: { status: { notIn: [...DECIDED] }, OR: [{ deliveryRecord: { dispatchRecord: { tripId } } }, { reportedByPortalAccountId: { not: null }, orderId: { in: trip.dispatchRecords.map((d) => d.orderId) } }] },
    });
    if (claims > 0) return held(tx, trip, `decide ${claims === 1 ? "the customer's claim" : `the ${claims} customer claims`} on it`);

    const requests = trip.cashAdvances.flatMap((a) => (a.approvalRequestId ? [a.approvalRequestId] : []));
    const statuses = new Map((await tx.approvalRequest.findMany({ where: { id: { in: requests } }, select: { id: true, status: true } })).map((r) => [r.id, r.status as string]));
    const advances = trip.cashAdvances.map((a) => ({ currency: a.currency, amount: a.amount, state: deriveAdvanceState(a, a.approvalRequestId ? (statuses.get(a.approvalRequestId) ?? null) : null) }));
    if (advances.some((a) => a.state === "PENDING_APPROVAL")) return held(tx, trip, "approve or void its cash advance");
    const given = advances.filter((a) => a.state === "ISSUED" && a.amount.greaterThan(0));
    if (given.length > 0 && settings["trips.requireReceipts"] === 1) return held(tx, trip, "enter its spend with receipts and settle it");

    const settlement = await tx.tripSettlement.create({
      data: { tripId, settledById: actorId, isDemo: trip.isDemo, notes: `Closed automatically: every delivery is confirmed.${given.length > 0 ? " The spend is not entered yet, so the cash given is used as a provisional cost." : ""}` },
      select: { id: true },
    });
    await tx.trip.update({ where: { id: tripId }, data: { status: "SETTLED" } });
    await tx.auditEvent.create({ data: { actorId, action: "TRIP_SETTLED", entityType: "Trip", entityId: tripId, afterData: { automatic: true, triggeredById, settlementId: settlement.id, cashPosition: computeCashPosition({ advances, spend: [], returns: [] }) } as Prisma.InputJsonValue } });
    const cash = [...new Set(given.map((a) => a.currency))].map((c) => `${c} ${given.filter((a) => a.currency === c).reduce((s, a) => s + Number(a.amount), 0).toFixed(2)}`).join(" and ");
    await tellManagers(tx, trip, "TRIP_CLOSED_BY_CUSTOMER", `Trip ${trip.reference} closed itself`, `Every delivery is confirmed.${cash ? ` ${cash} was given and no spend is entered: add what was spent, so the trip cost becomes actual.` : ""}`);
    return { state: "SETTLED" };
  }, TRANSACTION_OPTIONS);
}

async function held(tx: PrismaTransactionClient, trip: { id: string; reference: string }, todo: string): Promise<TripCloseResult> {
  await tellManagers(tx, trip, "TRIP_HELD_OPEN", `Trip ${trip.reference} is delivered but not closed`, `To close it: ${todo}.`);
  return { state: "HELD", reason: todo };
}

/** Once per trip and message: the check runs again after every later event. */
async function tellManagers(tx: PrismaTransactionClient, trip: { id: string }, type: "TRIP_CLOSED_BY_CUSTOMER" | "TRIP_HELD_OPEN", title: string, message: string) {
  const link = `/trips/${trip.id}`;
  if ((await tx.notification.count({ where: { type, link, message } })) > 0) return;
  await createNotificationForRoles(tx, ["SALES_MANAGER", "ADMINISTRATOR"], { type, title, message, link });
}

/** Best effort after an event that is already saved: the event stands whatever happens here. */
export async function tryCloseTrips(tripIds: Iterable<string | null | undefined>, actorId: string): Promise<void> {
  for (const id of new Set(tripIds)) {
    if (!id) continue;
    await closeTripAfterCustomerConfirmation(id, actorId).catch((error) => console.error(`Closing trip ${id} automatically failed:`, error));
  }
}

/** After a claim is decided: the trips that carried its order may now close. */
export async function tryCloseTripsOfClaim(claimId: string, actorId: string): Promise<void> {
  const claim = await prisma.invoiceClaim
    .findUnique({ where: { id: claimId }, select: { status: true, order: { select: { dispatchRecords: { where: { trip: { status: { in: ["DEPARTED", "COMPLETED"] } } }, select: { tripId: true } } } } } })
    .catch(() => null);
  if (!claim || !(DECIDED as readonly string[]).includes(claim.status)) return;
  await tryCloseTrips(claim.order?.dispatchRecords.map((d) => d.tripId) ?? [], actorId);
}
