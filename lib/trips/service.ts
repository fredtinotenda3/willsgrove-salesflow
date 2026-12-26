import "server-only";
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { createApprovalRequest, invalidateApprovalRequest } from "@/lib/approvals/requests";
import type { ApproverRole } from "@/lib/approvals/validation";
import { getSettingValues } from "@/lib/admin/settings-store";
import { checkFuelLine, deriveAdvanceState, normaliseCurrency, selectAdvanceApprovalPolicy, computeCashPosition } from "@/lib/trips/cash";
import {
  checkSettlementSeparation,
  checkTripAction,
  formatTripReference,
  hasTripCashPermission,
  odometerDistance,
  parseOdometer,
  stopKeyForOrder,
  type TripAction,
  HIRED_NO_DRIVER_ALLOWANCE,
} from "@/lib/trips/rules";
import type { TripStatusValue } from "@/lib/trips/constants";
import { rateDateFor } from "@/lib/trips/rates-core";
import { resolveLineStandards, StandardRateError } from "@/lib/trips/rates";
import type {
  CostLineInput,
  DispatchTripChoice,
  RecordAdvanceInput,
  SettleTripInput,
  SettlementCorrectionInput,
} from "@/lib/trips/validation";

/**
 * Milestone 17A -- trip, cash-advance and settlement mutations.
 *
 * Every mutation:
 *   - re-reads and row-locks the Trip (SELECT ... FOR UPDATE) inside its own
 *     transaction and re-checks the lifecycle rule there, so two users acting
 *     on one trip at once cannot both pass a stale check;
 *   - writes an AuditEvent in the same transaction;
 *   - keeps money per currency and never edits a money row: advances and cost
 *     lines are voided with a reason; a settled trip takes correction lines.
 *
 * Who may do what (route layer enforces "signed in"; the cash rules are here):
 *   attach/depart/return/cancel/change crew  any signed-in user, the same as
 *                                            dispatch itself (M10)
 *   advances, settlement, cost lines,        SALES_MANAGER, ADMINISTRATOR, or a
 *   allocation method, receipts              user flagged canManageTripCash
 */

export type TripResult<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; message: string };

export class TripRuleError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "TripRuleError";
  }
}

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

function fail(error: unknown): { ok: false; status: number; message: string } {
  if (error instanceof TripRuleError) return { ok: false, status: error.status, message: error.message };
  throw error;
}

export function generateTripReference(): string {
  return formatTripReference(new Date(), randomBytes(4).toString("hex"));
}

export type LockedTrip = {
  id: string;
  reference: string;
  status: TripStatusValue;
  vehicleId: string;
  driverId: string;
  assistantId: string;
  secondAssistantId: string | null;
  isDemo: boolean;
  odometerStartKm: Prisma.Decimal | null;
};

export async function lockTrip(tx: PrismaTransactionClient, tripId: string, action: TripAction): Promise<LockedTrip> {
  await tx.$queryRaw`SELECT "id" FROM "Trip" WHERE "id" = ${tripId} FOR UPDATE`;
  const trip = await tx.trip.findUnique({
    where: { id: tripId },
    select: { id: true, reference: true, status: true, vehicleId: true, driverId: true, assistantId: true, secondAssistantId: true, isDemo: true, odometerStartKm: true },
  });
  if (!trip) throw new TripRuleError(404, "Trip not found.");
  const check = checkTripAction(trip.status as TripStatusValue, action);
  if (!check.ok) throw new TripRuleError(409, check.message);
  return { ...trip, status: trip.status as TripStatusValue };
}

/** Serialises "is there already an open trip for this vehicle?" decisions. */
export async function lockVehicle(tx: PrismaTransactionClient, vehicleId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "Vehicle" WHERE "id" = ${vehicleId} FOR UPDATE`;
}

export async function loadTripCashActor(userId: string): Promise<{ id: string; role: string; canManageTripCash: boolean } | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, canManageTripCash: true, status: true } });
  if (!user || user.status !== "ACTIVE") return null;
  return { id: user.id, role: user.role, canManageTripCash: user.canManageTripCash };
}

async function requireTripCashActor(userId: string) {
  const actor = await loadTripCashActor(userId);
  if (!actor || !hasTripCashPermission(actor)) {
    throw new TripRuleError(403, "Only a sales manager, an administrator or a user allowed to handle trip cash can do this.");
  }
  return actor;
}

/** Same crew member id, treating "no second assistant" (null/undefined/"") as one value. */
export function sameAssistant(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a || null) === (b || null);
}

/** The people on a trip who can be handed cash: the driver and one or two assistants. */
export function tripCrewIds(trip: { driverId: string; assistantId: string; secondAssistantId?: string | null }): string[] {
  return [trip.driverId, trip.assistantId, ...(trip.secondAssistantId ? [trip.secondAssistantId] : [])];
}

export async function validateCrew(input: { vehicleId: string; driverId: string; assistantId: string; secondAssistantId?: string | null }) {
  const secondId = input.secondAssistantId || null;
  if (secondId && secondId === input.assistantId) throw new TripRuleError(400, "The second assistant must be a different person from the first assistant.");
  const [driver, assistant, secondAssistant, vehicle] = await Promise.all([
    prisma.personnel.findUnique({ where: { id: input.driverId }, select: { id: true, name: true, role: true, status: true } }),
    prisma.personnel.findUnique({ where: { id: input.assistantId }, select: { id: true, name: true, role: true, status: true } }),
    secondId ? prisma.personnel.findUnique({ where: { id: secondId }, select: { id: true, name: true, role: true, status: true } }) : Promise.resolve(null),
    prisma.vehicle.findUnique({ where: { id: input.vehicleId }, select: { id: true, registrationNumber: true, status: true } }),
  ]);
  if (!driver || driver.status !== "ACTIVE" || driver.role !== "DRIVER") throw new TripRuleError(400, "The selected driver is not a registered, active driver.");
  if (!assistant || assistant.status !== "ACTIVE" || assistant.role !== "DRIVER_ASSISTANT") throw new TripRuleError(400, "The selected driver's assistant is not a registered, active driver's assistant.");
  if (secondId && (!secondAssistant || secondAssistant.status !== "ACTIVE" || secondAssistant.role !== "DRIVER_ASSISTANT")) throw new TripRuleError(400, "The second assistant is not a registered, active driver's assistant.");
  if (!vehicle || vehicle.status !== "ACTIVE") throw new TripRuleError(400, "The selected vehicle is not a registered, active vehicle.");
  return { driver, assistant, secondAssistant, vehicle };
}

// ---------------------------------------------------------------------------
// Dispatch integration
// ---------------------------------------------------------------------------

export type AttachDispatchArgs = {
  dispatchRecordId: string;
  order: { id: string; reference: string; customerId: string; customerName: string; customerLocationId: string | null; locationLabel: string | null; deliveryAddress: string | null; isDemo: boolean };
  vehicleId: string;
  driverId: string;
  assistantId: string;
  /** Milestone 20: optional second assistant; must match the trip's when joining it. */
  secondAssistantId?: string | null;
  plannedDepartureAt: Date | null;
  choice: DispatchTripChoice | undefined;
  actorId: string;
  /** Milestone 19: a person's own grouping of orders into drops on Plan trip; absent = the default rule (stopKeyForOrder). */
  stopKeyOverride?: string;
  /** Milestone 62: entering a paper despatch sheet after the fact -- an invoice may join the sheet's trip though it has departed or returned (never once settled). Server scripts only. */
  lateEntry?: boolean;
};

/**
 * Puts a just-created dispatch on a trip, inside createDispatchRecord's own
 * transaction. Rules:
 *   - one OPEN (PLANNED) trip per vehicle and driver: "New trip" is refused
 *     while one exists (a truck may still run two trips in a day -- the first
 *     simply has to depart before the second is opened);
 *   - joining an existing trip needs the same vehicle, driver and assistant,
 *     and the trip must still be PLANNED;
 *   - no choice = join the open trip for this vehicle and driver if there is
 *     one, else open a new trip.
 * Throws TripRuleError (rolls the whole dispatch back) on any violation.
 */
export async function attachDispatchToTripTx(tx: PrismaTransactionClient, args: AttachDispatchArgs): Promise<{ tripId: string; reference: string; created: boolean }> {
  await lockVehicle(tx, args.vehicleId);
  const openForPair = await tx.trip.findFirst({
    where: { vehicleId: args.vehicleId, driverId: args.driverId, status: "PLANNED" },
    select: { id: true, reference: true, assistantId: true, secondAssistantId: true },
  });

  let trip: { id: string; reference: string };
  let created = false;
  if (args.choice?.mode === "existing") {
    await tx.$queryRaw`SELECT "id" FROM "Trip" WHERE "id" = ${args.choice.tripId} FOR UPDATE`;
    const chosen = await tx.trip.findUnique({ where: { id: args.choice.tripId }, select: { id: true, reference: true, status: true, vehicleId: true, driverId: true, assistantId: true, secondAssistantId: true } });
    if (!chosen) throw new TripRuleError(404, "The chosen trip no longer exists.");
    if (chosen.status !== "PLANNED" && !(args.lateEntry && (chosen.status === "DEPARTED" || chosen.status === "COMPLETED"))) throw new TripRuleError(409, `Trip ${chosen.reference} has already ${chosen.status === "CANCELLED" ? "been cancelled" : "departed"}; choose another trip or a new one.`);
    if (chosen.vehicleId !== args.vehicleId || chosen.driverId !== args.driverId || chosen.assistantId !== args.assistantId || !sameAssistant(chosen.secondAssistantId, args.secondAssistantId)) {
      throw new TripRuleError(409, `Trip ${chosen.reference} has a different vehicle, driver or assistants. Pick the same crew as the trip, or change the trip's crew first.`);
    }
    trip = chosen;
  } else {
    if (openForPair && args.choice?.mode === "new") {
      throw new TripRuleError(409, `Trip ${openForPair.reference} is still open for this vehicle and driver. Add this order to it, or depart or cancel it before starting a new trip.`);
    }
    if (openForPair) {
      if (openForPair.assistantId !== args.assistantId || !sameAssistant(openForPair.secondAssistantId, args.secondAssistantId)) {
        throw new TripRuleError(409, `Trip ${openForPair.reference} is open for this vehicle and driver with a different crew of assistants. Choose that trip's assistants, or change the trip's crew first.`);
      }
      trip = openForPair;
    } else {
      trip = await tx.trip.create({
        data: {
          reference: generateTripReference(),
          vehicleId: args.vehicleId,
          driverId: args.driverId,
          assistantId: args.assistantId,
          secondAssistantId: args.secondAssistantId || null,
          plannedDepartureAt: args.plannedDepartureAt,
          createdById: args.actorId,
          isDemo: args.order.isDemo,
        },
        select: { id: true, reference: true },
      });
      created = true;
      await tx.auditEvent.create({
        data: { actorId: args.actorId, action: "TRIP_CREATED", entityType: "Trip", entityId: trip.id, afterData: { reference: trip.reference, vehicleId: args.vehicleId, driverId: args.driverId, assistantId: args.assistantId, secondAssistantId: args.secondAssistantId || null } },
      });
    }
  }

  const stopKey = args.stopKeyOverride ?? stopKeyForOrder(args.order);
  let stop = await tx.tripStop.findUnique({ where: { tripId_stopKey: { tripId: trip.id, stopKey } }, select: { id: true } });
  if (!stop) {
    const last = await tx.tripStop.aggregate({ where: { tripId: trip.id }, _max: { sequence: true } });
    const place = args.order.locationLabel ?? args.order.deliveryAddress ?? "address not recorded";
    stop = await tx.tripStop.create({
      data: { tripId: trip.id, sequence: (last._max.sequence ?? 0) + 1, stopKey, customerLocationId: args.order.customerLocationId, label: `${args.order.customerName} – ${place}`.slice(0, 300) },
      select: { id: true },
    });
  }
  await tx.dispatchRecord.update({ where: { id: args.dispatchRecordId }, data: { tripId: trip.id, tripStopId: stop.id } });
  await tx.auditEvent.create({
    data: { actorId: args.actorId, action: "TRIP_DISPATCH_ATTACHED", entityType: "Trip", entityId: trip.id, afterData: { dispatchRecordId: args.dispatchRecordId, orderId: args.order.id, orderReference: args.order.reference, tripStopId: stop.id } },
  });
  return { tripId: trip.id, reference: trip.reference, created };
}

// ---------------------------------------------------------------------------
// Cash advances
// ---------------------------------------------------------------------------

type AdvanceTrip = { id: string; reference: string; driverId: string; assistantId: string; secondAssistantId?: string | null; isDemo: boolean };

/**
 * Records advance lines on a trip (inside the caller's transaction, with the
 * trip already locked). Per currency, the trip's running total (issued +
 * pending + this submission) is tested against active TRIPS approval
 * policies; when one fires, an M8 ApprovalRequest is raised and the new lines
 * count as cash only once it is approved.
 */
const isHiredTrip = async (tx: PrismaTransactionClient, tripId: string) => (await tx.tripCostLine.count({ where: { tripId, category: "VEHICLE_HIRE", voidedAt: null } })) > 0;

export async function recordAdvancesTx(tx: PrismaTransactionClient, trip: AdvanceTrip, input: RecordAdvanceInput, actorId: string, options: { standardsOn?: Date } = {}) {
  const crew = new Set(tripCrewIds(trip));
  for (const line of input.lines) {
    if (!crew.has(line.receivedById)) throw new TripRuleError(400, "Cash can only be handed to this trip's driver or assistants.");
    if (!normaliseCurrency(line.currency)) throw new TripRuleError(400, `"${line.currency}" is not a three-letter currency code.`);
  }

  if (input.lines.some((l) => l.purpose === "DRIVER_ALLOWANCE") && (await isHiredTrip(tx, trip.id))) throw new TripRuleError(409, HIRED_NO_DRIVER_ALLOWANCE);

  // Milestone 32: a line filled from a standard rate is re-checked here, and its standard amount worked out from the stored rate.
  let standards;
  try {
    standards = await resolveLineStandards(tx, input.lines, rateDateFor(options.standardsOn ?? new Date()));
  } catch (error) {
    if (error instanceof StandardRateError) throw new TripRuleError(error.status, error.message);
    throw error;
  }

  const existing = await tx.tripCashAdvance.findMany({ where: { tripId: trip.id }, select: { currency: true, amount: true, voidedAt: true, approvalRequestId: true } });
  const requestIds = [...new Set(existing.map((e) => e.approvalRequestId).filter((id): id is string => id !== null))];
  const statuses = new Map((await tx.approvalRequest.findMany({ where: { id: { in: requestIds } }, select: { id: true, status: true } })).map((r) => [r.id, r.status as string]));

  const now = new Date();
  const policies = await tx.approvalPolicy.findMany({
    where: {
      module: "TRIPS",
      actionType: "TRIP_ADVANCE_EXCEEDS_THRESHOLD",
      active: true,
      OR: [{ effectiveFrom: null }, { effectiveFrom: { lte: now } }],
      AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }] }],
    },
    select: { id: true, currency: true, thresholdAmount: true, requiredApproverRole: true },
  });

  const currencies = [...new Set(input.lines.map((l) => l.currency))].sort();
  const requestByCurrency = new Map<string, string>();
  for (const currency of currencies) {
    const already = existing
      .filter((e) => e.currency === currency)
      .filter((e) => {
        const state = deriveAdvanceState(e, e.approvalRequestId ? (statuses.get(e.approvalRequestId) ?? null) : null);
        return state === "ISSUED" || state === "PENDING_APPROVAL";
      })
      .reduce((s, e) => s.plus(e.amount), D(0));
    const submission = input.lines.filter((l) => l.currency === currency).reduce((s, l) => s.plus(D(l.amount)), D(0));
    const after = already.plus(submission);
    const policy = selectAdvanceApprovalPolicy(policies, currency, after);
    if (!policy) continue;
    const request = await createApprovalRequest(tx, {
      module: "TRIPS",
      actionType: "TRIP_ADVANCE_EXCEEDS_THRESHOLD",
      tripId: trip.id,
      policyId: policy.id,
      requiredApproverRole: policy.requiredApproverRole as ApproverRole,
      requestedById: actorId,
      reason: input.reason ?? null,
      submittedValues: {
        tripReference: trip.reference,
        currency,
        thisAdvance: submission.toFixed(2),
        tripTotalAfter: after.toFixed(2),
        threshold: D(policy.thresholdAmount as Prisma.Decimal).toFixed(2),
        lines: input.lines.filter((l) => l.currency === currency).map((l) => ({ purpose: l.purpose, amount: D(l.amount).toFixed(2) })),
      },
      isDemo: trip.isDemo,
    });
    requestByCurrency.set(currency, request.id);
  }

  const created = [];
  for (const [index, line] of input.lines.entries()) {
    const standard = standards[index];
    created.push(
      await tx.tripCashAdvance.create({
        data: {
          standardRateId: standard?.standardRateId ?? null,
          standardQuantity: standard?.standardQuantity ?? null,
          standardAmount: standard?.standardAmount ?? null,
          varianceReason: standard && line.varianceReason ? line.varianceReason : null,
          tripId: trip.id,
          currency: line.currency,
          amount: D(line.amount),
          purpose: line.purpose,
          issuedById: actorId,
          receivedById: line.receivedById,
          approvalRequestId: requestByCurrency.get(line.currency) ?? null,
          notes: line.notes ?? null,
          isDemo: trip.isDemo,
        },
        select: { id: true, currency: true, amount: true, purpose: true, approvalRequestId: true, standardRateId: true, standardAmount: true, varianceReason: true },
      })
    );
  }
  await tx.auditEvent.create({
    data: {
      actorId,
      action: "TRIP_ADVANCE_RECORDED",
      entityType: "Trip",
      entityId: trip.id,
      afterData: {
        lines: created.map((c) => ({ id: c.id, currency: c.currency, amount: c.amount.toFixed(2), purpose: c.purpose, approvalRequestId: c.approvalRequestId, standardRateId: c.standardRateId, standardAmount: c.standardAmount?.toFixed(2) ?? null, varianceReason: c.varianceReason })),
        approvalRequests: Object.fromEntries(requestByCurrency),
      },
    },
  });
  return { lineIds: created.map((c) => c.id), approvalRequests: [...requestByCurrency.entries()].map(([currency, requestId]) => ({ currency, requestId })) };
}

export async function recordTripAdvances(tripId: string, input: RecordAdvanceInput, userId: string): Promise<TripResult<{ approvalRequests: { currency: string; requestId: string }[] }>> {
  try {
    const actor = await requireTripCashActor(userId);
    const result = await prisma.$transaction(async (tx) => {
      const trip = await lockTrip(tx, tripId, "RECORD_ADVANCE");
      return recordAdvancesTx(tx, trip, input, actor.id);
    }, TRANSACTION_OPTIONS);
    return { ok: true, approvalRequests: result.approvalRequests };
  } catch (error) {
    return fail(error);
  }
}

export async function voidTripAdvance(tripId: string, advanceId: string, reason: string, userId: string): Promise<TripResult> {
  try {
    const actor = await requireTripCashActor(userId);
    await prisma.$transaction(async (tx) => {
      await lockTrip(tx, tripId, "VOID_ADVANCE");
      const line = await tx.tripCashAdvance.findUnique({ where: { id: advanceId }, select: { id: true, tripId: true, voidedAt: true, approvalRequestId: true, currency: true, amount: true } });
      if (!line || line.tripId !== tripId) throw new TripRuleError(404, "Advance line not found on this trip.");
      if (line.voidedAt) throw new TripRuleError(409, "This advance line is already voided.");
      await tx.tripCashAdvance.update({ where: { id: advanceId }, data: { voidedAt: new Date(), voidedById: actor.id, voidReason: reason } });
      if (line.approvalRequestId) {
        const remaining = await tx.tripCashAdvance.count({ where: { approvalRequestId: line.approvalRequestId, voidedAt: null } });
        if (remaining === 0) await invalidateApprovalRequest(tx, line.approvalRequestId, "Every advance line on this request was voided.");
      }
      await tx.auditEvent.create({
        data: { actorId: actor.id, action: "TRIP_ADVANCE_VOIDED", entityType: "Trip", entityId: tripId, beforeData: { advanceId, currency: line.currency, amount: line.amount.toFixed(2) }, afterData: { reason } },
      });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// Depart / return / cancel / crew
// ---------------------------------------------------------------------------

/**
 * Departs the trip and every PLANNED dispatch on it -- the truck leaves with
 * everything loaded on it. `odometerOptional` exists only for non-interactive
 * callers that replay history (seed scripts, integration tests); no route
 * passes it, so the trips.requireOdometer setting always applies to people.
 *
 * Deliberately NOT a rule: "a vehicle can only be on one trip at a time".
 * A forgotten return would then block the next day's dispatch; instead the
 * trip page and list flag a vehicle that is on more than one open trip.
 */
export async function departTrip(tripId: string, odometerRaw: string | undefined, actorId: string, options: { odometerOptional?: boolean; departedAt?: Date } = {}): Promise<TripResult> {
  try {
    const settings = await getSettingValues();
    const odometer = parseOdometer(odometerRaw ?? null);
    if (odometerRaw && !odometer) throw new TripRuleError(400, "Enter the odometer reading in km, e.g. 182345.");
    // Milestone 62: a past departure read off a paper despatch sheet. Never a future one; the audit trail says it was entered later.
    if (options.departedAt && options.departedAt.getTime() > Date.now()) throw new TripRuleError(400, "A departure cannot be recorded in the future.");
    if (settings["trips.requireOdometer"] === 1 && !odometer && !options.odometerOptional) throw new TripRuleError(400, "Record the odometer reading at departure (depart from the trip page).");

    await prisma.$transaction(async (tx) => {
      const trip = await lockTrip(tx, tripId, "DEPART");

      const advances = await tx.tripCashAdvance.findMany({ where: { tripId, voidedAt: null, approvalRequestId: { not: null } }, select: { approvalRequestId: true } });
      if (advances.length > 0) {
        const pending = await tx.approvalRequest.count({ where: { id: { in: advances.map((a) => a.approvalRequestId as string) }, status: { in: ["PENDING", "DRAFT"] } } });
        if (pending > 0) throw new TripRuleError(409, "A cash advance on this trip is waiting for approval. Get it approved, or void it, before departure.");
      }

      const planned = await tx.dispatchRecord.findMany({ where: { tripId, status: "PLANNED" }, select: { id: true } });
      if (planned.length === 0) throw new TripRuleError(409, "This trip has no planned dispatch to depart with.");

      const now = options.departedAt ?? new Date();
      await tx.trip.update({ where: { id: tripId }, data: { status: "DEPARTED", departedAt: now, departedById: actorId, odometerStartKm: odometer } });
      for (const d of planned) {
        await tx.dispatchRecord.update({ where: { id: d.id }, data: { status: "DEPARTED", departedAt: now, departedById: actorId } });
        await tx.auditEvent.create({ data: { actorId, action: "DISPATCH_RECORD_DEPARTED", entityType: "DispatchRecord", entityId: d.id, afterData: { tripId, tripReference: trip.reference } } });
      }
      await tx.auditEvent.create({
        data: { actorId, action: "TRIP_DEPARTED", entityType: "Trip", entityId: tripId, afterData: { odometerStartKm: odometer?.toFixed(1) ?? null, dispatches: planned.length, ...(options.departedAt ? { departedAt: options.departedAt.toISOString(), enteredAfterTheFact: true } : {}) } },
      });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function recordTripReturn(tripId: string, odometerRaw: string | undefined, actorId: string, options: { odometerOptional?: boolean; returnedAt?: Date } = {}): Promise<TripResult> {
  try {
    const settings = await getSettingValues();
    const odometer = parseOdometer(odometerRaw ?? null);
    if (odometerRaw && !odometer) throw new TripRuleError(400, "Enter the odometer reading in km, e.g. 182612.");
    if (settings["trips.requireOdometer"] === 1 && !odometer && !options.odometerOptional) throw new TripRuleError(400, "Record the odometer reading on return.");

    await prisma.$transaction(async (tx) => {
      const trip = await lockTrip(tx, tripId, "RETURN");
      const open = await tx.dispatchRecord.findMany({
        where: { tripId, status: { notIn: ["DELIVERED", "CANCELLED"] } },
        select: { order: { select: { reference: true } } },
      });
      if (open.length > 0) {
        throw new TripRuleError(409, `Record the delivery outcome first for: ${open.map((d) => d.order.reference).join(", ")}.`);
      }
      const distance = odometerDistance(trip.odometerStartKm, odometer);
      if (!distance.ok) throw new TripRuleError(400, distance.message);
      // Milestone 62: a past return read off a paper despatch sheet. Never a future one.
      if (options.returnedAt && options.returnedAt.getTime() > Date.now()) throw new TripRuleError(400, "A return cannot be recorded in the future.");
      await tx.trip.update({ where: { id: tripId }, data: { status: "COMPLETED", returnedAt: options.returnedAt ?? new Date(), returnedById: actorId, odometerEndKm: odometer } });
      await tx.auditEvent.create({
        data: { actorId, action: "TRIP_RETURNED", entityType: "Trip", entityId: tripId, afterData: { odometerEndKm: odometer?.toFixed(1) ?? null, distanceKm: distance.km, ...(options.returnedAt ? { returnedAt: options.returnedAt.toISOString(), enteredAfterTheFact: true } : {}) } },
      });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function cancelTrip(tripId: string, reason: string, actorId: string): Promise<TripResult> {
  try {
    await prisma.$transaction(async (tx) => {
      await lockTrip(tx, tripId, "CANCEL");
      const live = await tx.dispatchRecord.count({ where: { tripId, status: { not: "CANCELLED" } } });
      if (live > 0) throw new TripRuleError(409, "Cancel this trip's dispatches first (or depart the trip).");
      const cash = await tx.tripCashAdvance.count({ where: { tripId, voidedAt: null } });
      if (cash > 0) throw new TripRuleError(409, "Void this trip's cash advance first, recording that the cash came back before departure.");
      await tx.trip.update({ where: { id: tripId }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelledById: actorId, cancellationReason: reason } });
      await tx.auditEvent.create({ data: { actorId, action: "TRIP_CANCELLED", entityType: "Trip", entityId: tripId, afterData: { reason } } });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

/**
 * Changes a trip's vehicle, driver and/or assistant, and the same fields on
 * every dispatch still on the road with it. Each dispatch gets the same
 * DISPATCH_ASSIGNMENT_CHANGED event createDispatchRecord/changeDispatchAssignment
 * write, so the order's Fulfilment History keeps reading correctly.
 */
export async function changeTripCrew(tripId: string, input: { vehicleId?: string; driverId?: string; assistantId?: string; /** undefined = leave as is; null = no second assistant */ secondAssistantId?: string | null; reason: string }, actorId: string): Promise<TripResult> {
  try {
    const current = await prisma.trip.findUnique({ where: { id: tripId }, select: { vehicleId: true, driverId: true, assistantId: true, secondAssistantId: true } });
    if (!current) throw new TripRuleError(404, "Trip not found.");
    const next = {
      vehicleId: input.vehicleId ?? current.vehicleId,
      driverId: input.driverId ?? current.driverId,
      assistantId: input.assistantId ?? current.assistantId,
      secondAssistantId: input.secondAssistantId === undefined ? current.secondAssistantId : input.secondAssistantId || null,
    };
    if (next.vehicleId === current.vehicleId && next.driverId === current.driverId && next.assistantId === current.assistantId && sameAssistant(next.secondAssistantId, current.secondAssistantId)) {
      throw new TripRuleError(400, "Nothing would change: the trip already has this crew and vehicle.");
    }
    const crew = await validateCrew(next);

    await prisma.$transaction(async (tx) => {
      await lockVehicle(tx, next.vehicleId);
      const trip = await lockTrip(tx, tripId, "CHANGE_CREW");
      if (trip.status === "PLANNED" && (next.vehicleId !== trip.vehicleId || next.driverId !== trip.driverId)) {
        const clash = await tx.trip.findFirst({ where: { vehicleId: next.vehicleId, driverId: next.driverId, status: "PLANNED", id: { not: tripId } }, select: { reference: true } });
        if (clash) throw new TripRuleError(409, `Trip ${clash.reference} is already open for that vehicle and driver.`);
      }
      const dispatches = await tx.dispatchRecord.findMany({
        where: { tripId, status: { in: ["PLANNED", "DEPARTED"] } },
        select: { id: true, status: true, driverId: true, assistantId: true, secondAssistantId: true, vehicleId: true, driver: { select: { name: true } }, assistant: { select: { name: true } }, secondAssistant: { select: { name: true } }, vehicle: { select: { registrationNumber: true } } },
      });
      await tx.trip.update({ where: { id: tripId }, data: next });
      for (const d of dispatches) {
        await tx.dispatchRecord.update({ where: { id: d.id }, data: next });
        await tx.auditEvent.create({
          data: {
            actorId,
            action: "DISPATCH_ASSIGNMENT_CHANGED",
            entityType: "DispatchRecord",
            entityId: d.id,
            beforeData: { driverId: d.driverId, assistantId: d.assistantId, secondAssistantId: d.secondAssistantId, vehicleId: d.vehicleId, driverName: d.driver?.name ?? null, assistantName: d.assistant?.name ?? null, secondAssistantName: d.secondAssistant?.name ?? null, vehicleRegistration: d.vehicle?.registrationNumber ?? null },
            afterData: { ...next, driverName: crew.driver.name, assistantName: crew.assistant.name, secondAssistantName: crew.secondAssistant?.name ?? null, vehicleRegistration: crew.vehicle.registrationNumber, reason: input.reason, dispatchStatusAtChange: d.status, tripId },
          },
        });
      }
      await tx.auditEvent.create({ data: { actorId, action: "TRIP_CREW_CHANGED", entityType: "Trip", entityId: tripId, beforeData: current, afterData: { ...next, reason: input.reason } } });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

export async function settleTrip(tripId: string, input: SettleTripInput, userId: string): Promise<TripResult<{ settlementId: string }>> {
  try {
    const actor = await requireTripCashActor(userId);
    const settings = await getSettingValues();
    for (const line of input.lines) {
      const fuel = checkFuelLine(line);
      if (fuel) throw new TripRuleError(400, fuel);
      if ((line.litres || line.pricePerLitre) && line.category !== "FUEL") throw new TripRuleError(400, "Litres and price per litre only apply to fuel lines.");
      if (settings["trips.requireReceipts"] === 1 && !line.receiptReference) throw new TripRuleError(400, "Every spend line needs a receipt reference (trip settings require receipts).");
    }

    const settlementId = await prisma.$transaction(async (tx) => {
      const trip = await lockTrip(tx, tripId, "SETTLE");
      if (input.lines.some((l) => l.category === "DRIVER_ALLOWANCE" && Number(l.amount) > 0) && (await isHiredTrip(tx, tripId))) throw new TripRuleError(409, HIRED_NO_DRIVER_ALLOWANCE);
      const advances = await tx.tripCashAdvance.findMany({ where: { tripId, voidedAt: null }, select: { issuedById: true, currency: true, amount: true, approvalRequestId: true, voidedAt: true } });
      const reqIds = [...new Set(advances.map((a) => a.approvalRequestId).filter((id): id is string => id !== null))];
      const statuses = new Map((await tx.approvalRequest.findMany({ where: { id: { in: reqIds } }, select: { id: true, status: true } })).map((r) => [r.id, r.status as string]));
      const states = advances.map((a) => ({ ...a, state: deriveAdvanceState(a, a.approvalRequestId ? (statuses.get(a.approvalRequestId) ?? null) : null) }));
      if (states.some((a) => a.state === "PENDING_APPROVAL")) throw new TripRuleError(409, "A cash advance on this trip is still awaiting approval. Decide or void it before settling.");

      // Milestone 33: cash given in a currency must be accounted for -- by spend (cash or fuel account) or cash
      // returned. A settlement with nothing recorded against the cash leaves the trip with no actual cost.
      for (const currency of new Set(states.filter((a) => a.state === "ISSUED" && D(a.amount).greaterThan(0)).map((a) => a.currency))) {
        const spent = input.lines.some((l) => l.currency === currency && D(l.amount).greaterThan(0));
        const returned = input.cashReturns.some((r) => r.currency === currency && D(r.amount).greaterThan(0));
        if (!spent && !returned) throw new TripRuleError(400, `Cash was given in ${currency} but no spend and no cash returned are entered for it. Enter what was spent (fuel, tolls, allowances) and any cash brought back before settling.`);
      }

      const issuers = [...new Set(states.filter((a) => a.state === "ISSUED").map((a) => a.issuedById))];
      const separation = checkSettlementSeparation(actor, issuers, input.sameUserOverrideReason);
      if (!separation.ok) throw new TripRuleError(403, separation.message);

      const settlement = await tx.tripSettlement.create({
        data: {
          tripId,
          settledById: actor.id,
          sameUserOverrideReason: separation.override ? (input.sameUserOverrideReason ?? null) : null,
          notes: input.notes ?? null,
          isDemo: trip.isDemo,
          lines: {
            create: input.lines.map((l) => ({
              category: l.category,
              paymentMethod: l.paymentMethod,
              currency: l.currency,
              amount: D(l.amount),
              litres: l.litres ? D(l.litres) : null,
              pricePerLitre: l.pricePerLitre ? D(l.pricePerLitre) : null,
              receiptReference: l.receiptReference ?? null,
              description: l.description ?? null,
              enteredById: actor.id,
            })),
          },
          cashReturns: { create: input.cashReturns.filter((r) => D(r.amount).greaterThan(0)).map((r) => ({ currency: r.currency, amount: D(r.amount) })) },
        },
        select: { id: true },
      });
      await tx.trip.update({ where: { id: tripId }, data: { status: "SETTLED" } });

      const position = computeCashPosition({
        advances: states.map((a) => ({ currency: a.currency, amount: a.amount, state: a.state })),
        spend: input.lines.map((l) => ({ currency: l.currency, amount: l.amount, paymentMethod: l.paymentMethod })),
        returns: input.cashReturns,
      });
      await tx.auditEvent.create({
        data: {
          actorId: actor.id,
          action: separation.override ? "TRIP_SETTLED_WITH_OVERRIDE" : "TRIP_SETTLED",
          entityType: "Trip",
          entityId: tripId,
          afterData: { settlementId: settlement.id, cashPosition: position, overrideReason: separation.override ? input.sameUserOverrideReason : null } as Prisma.InputJsonValue,
        },
      });
      return settlement.id;
    }, TRANSACTION_OPTIONS);
    return { ok: true, settlementId };
  } catch (error) {
    return fail(error);
  }
}

export async function addSettlementCorrection(tripId: string, input: SettlementCorrectionInput, userId: string): Promise<TripResult> {
  try {
    const actor = await requireTripCashActor(userId);
    await prisma.$transaction(async (tx) => {
      await lockTrip(tx, tripId, "CORRECT_SETTLEMENT");
      const settlement = await tx.tripSettlement.findUnique({ where: { tripId }, select: { id: true } });
      if (!settlement) throw new TripRuleError(409, "This trip has no settlement to correct.");
      const issuers = (await tx.tripCashAdvance.findMany({ where: { tripId, voidedAt: null }, select: { issuedById: true } })).map((a) => a.issuedById);
      const separation = checkSettlementSeparation(actor, [...new Set(issuers)], input.reason);
      if (!separation.ok) throw new TripRuleError(403, separation.message);
      if (input.kind === "line") {
        await tx.tripSettlementLine.create({
          data: { settlementId: settlement.id, category: input.category, paymentMethod: input.paymentMethod, currency: input.currency, amount: D(input.amount), receiptReference: input.receiptReference ?? null, correctionReason: input.reason, enteredById: actor.id },
        });
      } else {
        await tx.tripCashReturn.create({ data: { settlementId: settlement.id, currency: input.currency, amount: D(input.amount), correctionReason: input.reason } });
      }
      await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_SETTLEMENT_CORRECTED", entityType: "Trip", entityId: tripId, afterData: input as unknown as Prisma.InputJsonValue } });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

// ---------------------------------------------------------------------------
// Cost lines and allocation method
// ---------------------------------------------------------------------------

export async function addTripCostLine(tripId: string, input: CostLineInput, userId: string): Promise<TripResult> {
  try {
    const actor = await requireTripCashActor(userId);
    await prisma.$transaction(async (tx) => {
      const trip = await lockTrip(tx, tripId, "ADD_COST");
      if (input.category === "VEHICLE_HIRE") {
        const driverCash = await tx.tripCashAdvance.count({ where: { tripId, purpose: "DRIVER_ALLOWANCE", voidedAt: null } });
        if (driverCash > 0) throw new TripRuleError(409, "A driver allowance is recorded on this trip. Void it first: a hired truck's driver gets no allowance.");
      }
      const amount = input.basis === "STANDARD" ? D(input.quantity).times(D(input.rate)).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP) : D(input.amount);
      const line = await tx.tripCostLine.create({
        data: {
          tripId,
          category: input.category,
          basis: input.basis,
          currency: input.currency,
          amount,
          quantity: input.basis === "STANDARD" ? D(input.quantity) : null,
          unit: input.basis === "STANDARD" ? input.unit : null,
          rate: input.basis === "STANDARD" ? D(input.rate) : null,
          description: input.description ?? null,
          enteredById: actor.id,
          isDemo: trip.isDemo,
        },
        select: { id: true },
      });
      await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_COST_LINE_ADDED", entityType: "Trip", entityId: tripId, afterData: { costLineId: line.id, ...input, amount: amount.toFixed(4) } as Prisma.InputJsonValue } });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function voidTripCostLine(tripId: string, costLineId: string, reason: string, userId: string): Promise<TripResult> {
  try {
    const actor = await requireTripCashActor(userId);
    await prisma.$transaction(async (tx) => {
      await lockTrip(tx, tripId, "ADD_COST");
      const line = await tx.tripCostLine.findUnique({ where: { id: costLineId }, select: { tripId: true, voidedAt: true, amount: true, currency: true } });
      if (!line || line.tripId !== tripId) throw new TripRuleError(404, "Cost line not found on this trip.");
      if (line.voidedAt) throw new TripRuleError(409, "This cost line is already voided.");
      await tx.tripCostLine.update({ where: { id: costLineId }, data: { voidedAt: new Date(), voidedById: actor.id, voidReason: reason } });
      await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_COST_LINE_VOIDED", entityType: "Trip", entityId: tripId, beforeData: { costLineId, currency: line.currency, amount: line.amount.toFixed(4) }, afterData: { reason } } });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

export async function setTripAllocationMethod(tripId: string, method: "PER_DROP_THEN_VALUE" | "SALES_VALUE" | "EQUAL_PER_ORDER" | "QUANTITY_SINGLE_UNIT", reason: string, userId: string): Promise<TripResult> {
  try {
    const actor = await requireTripCashActor(userId);
    await prisma.$transaction(async (tx) => {
      await lockTrip(tx, tripId, "CHANGE_ALLOCATION");
      const before = await tx.trip.findUnique({ where: { id: tripId }, select: { allocationMethod: true } });
      if (before?.allocationMethod === method) throw new TripRuleError(400, "The trip already uses that method.");
      await tx.trip.update({ where: { id: tripId }, data: { allocationMethod: method } });
      await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_ALLOCATION_METHOD_CHANGED", entityType: "Trip", entityId: tripId, beforeData: { method: before?.allocationMethod ?? null }, afterData: { method, reason } } });
    }, TRANSACTION_OPTIONS);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}

/** Advance totals are needed by the dispatch route before it opens its own transaction. */
export async function assertCanRecordAdvances(userId: string): Promise<TripResult> {
  try {
    await requireTripCashActor(userId);
    return { ok: true };
  } catch (error) {
    return fail(error);
  }
}
