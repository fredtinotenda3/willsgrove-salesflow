import { Prisma } from "@prisma/client";
import type { TripStatusValue } from "@/lib/trips/constants";

/**
 * Milestone 17A -- trip business rules (pure): lifecycle, permissions,
 * separation of duties, odometer and drop identity.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

export type TripAction = "ADD_DISPATCH" | "RECORD_ADVANCE" | "VOID_ADVANCE" | "DEPART" | "RETURN" | "CANCEL" | "SETTLE" | "CORRECT_SETTLEMENT" | "ADD_COST" | "CHANGE_CREW" | "CHANGE_ALLOCATION";

const ALLOWED: Record<TripAction, readonly TripStatusValue[]> = {
  ADD_DISPATCH: ["PLANNED"],
  RECORD_ADVANCE: ["PLANNED", "DEPARTED"], // a top-up on the road is still an advance
  VOID_ADVANCE: ["PLANNED", "DEPARTED", "COMPLETED"],
  DEPART: ["PLANNED"],
  RETURN: ["DEPARTED"],
  CANCEL: ["PLANNED"],
  SETTLE: ["COMPLETED"],
  CORRECT_SETTLEMENT: ["SETTLED"],
  ADD_COST: ["PLANNED", "DEPARTED", "COMPLETED", "SETTLED"],
  CHANGE_CREW: ["PLANNED", "DEPARTED"],
  CHANGE_ALLOCATION: ["PLANNED", "DEPARTED", "COMPLETED", "SETTLED"],
};

const ACTION_WORDS: Record<TripAction, string> = {
  ADD_DISPATCH: "take new dispatches",
  RECORD_ADVANCE: "take a cash advance",
  VOID_ADVANCE: "have an advance voided",
  DEPART: "depart",
  RETURN: "have its return recorded",
  CANCEL: "be cancelled",
  SETTLE: "be settled",
  CORRECT_SETTLEMENT: "take a settlement correction",
  ADD_COST: "take cost lines",
  CHANGE_CREW: "have its crew or vehicle changed",
  CHANGE_ALLOCATION: "have its allocation method changed",
};

export function checkTripAction(status: TripStatusValue, action: TripAction): { ok: true } | { ok: false; message: string } {
  if (ALLOWED[action].includes(status)) return { ok: true };
  return { ok: false, message: `A ${status.toLowerCase()} trip cannot ${ACTION_WORDS[action]}.` };
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export type TripCashActor = { id: string; role: string; canManageTripCash: boolean };

/** Issue/void advances, settle trips, enter cost lines: managers, administrators, or a user an administrator flagged. */
export function hasTripCashPermission(actor: { role: string; canManageTripCash: boolean }): boolean {
  return actor.role === "SALES_MANAGER" || actor.role === "ADMINISTRATOR" || actor.canManageTripCash;
}

/**
 * Separation of duties on settlement: the settler must not have issued any
 * of the trip's (non-voided) advance lines. An ADMINISTRATOR may override,
 * but only with a stated reason, which is stored and audited.
 */
export function checkSettlementSeparation(
  settler: { id: string; role: string },
  issuerIds: readonly string[],
  overrideReason: string | null | undefined
): { ok: true; override: boolean } | { ok: false; message: string } {
  if (!issuerIds.includes(settler.id)) return { ok: true, override: false };
  if (settler.role !== "ADMINISTRATOR") {
    return { ok: false, message: "You issued cash on this trip, so another user must settle it." };
  }
  if (!overrideReason || overrideReason.trim().length < 10) {
    return { ok: false, message: "You issued cash on this trip. An administrator override needs a reason of at least 10 characters." };
  }
  return { ok: true, override: true };
}

// ---------------------------------------------------------------------------
// Odometer
// ---------------------------------------------------------------------------

export const ODOMETER_MAX_KM = 9_999_999;

export function parseOdometer(raw: string | number | null | undefined): Prisma.Decimal | null {
  if (raw === null || raw === undefined || String(raw).trim() === "") return null;
  const text = String(raw).trim();
  if (!/^\d{1,7}(\.\d)?$/.test(text)) return null;
  const value = D(text);
  return value.greaterThan(ODOMETER_MAX_KM) ? null : value;
}

/** Distance from the two readings; null when either is missing. Refuses an end below the start. */
export function odometerDistance(start: Prisma.Decimal.Value | null, end: Prisma.Decimal.Value | null): { ok: true; km: string | null } | { ok: false; message: string } {
  if (start === null || end === null) return { ok: true, km: null };
  const km = D(end).minus(D(start));
  if (km.isNegative()) return { ok: false, message: `The return reading (${D(end).toFixed(1)} km) is below the departure reading (${D(start).toFixed(1)} km).` };
  return { ok: true, km: km.toFixed(1) };
}

// ---------------------------------------------------------------------------
// Drops
// ---------------------------------------------------------------------------

export function normaliseAddress(address: string): string {
  return address.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

/**
 * Identity of an order's drop on a trip: its customer location when it has
 * one, else its customer plus the normalised free-text delivery address, else
 * the customer alone. Two orders with the same key are one drop.
 */
export function stopKeyForOrder(order: { customerId: string; customerLocationId: string | null; deliveryAddress: string | null }): string {
  if (order.customerLocationId) return `loc:${order.customerLocationId}`;
  const address = order.deliveryAddress ? normaliseAddress(order.deliveryAddress) : "";
  return address ? `addr:${order.customerId}:${address.slice(0, 160)}` : `cust:${order.customerId}`;
}

/** A trip reference: TRP-YYYYMMDD-8HEX (same shape as the other references in this system). */
export function formatTripReference(now: Date, randomHex8: string): string {
  return `TRP-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${randomHex8.toUpperCase()}`;
}

// ---------------------------------------------------------------------------
// Unsettled advances
// ---------------------------------------------------------------------------

/**
 * Hours a trip's advance has gone without settlement: from the recorded
 * return, else from departure, else from the first issue. Null for trips that
 * are settled or cancelled.
 */
export function unsettledAgeHours(trip: { status: TripStatusValue; returnedAt: Date | null; departedAt: Date | null; firstIssuedAt: Date | null }, now: Date): number | null {
  if (trip.status === "SETTLED" || trip.status === "CANCELLED") return null;
  const from = trip.returnedAt ?? trip.departedAt ?? trip.firstIssuedAt;
  if (!from) return null;
  return Math.max(0, Math.floor((now.getTime() - from.getTime()) / 3_600_000));
}

/** Overdue = returned more than `dueHours` ago and still not settled (a trip still on the road is never overdue). */
export function isSettlementOverdue(trip: { status: TripStatusValue; returnedAt: Date | null; departedAt: Date | null }, dueHours: number, now: Date): boolean {
  if (trip.status !== "COMPLETED" && trip.status !== "DEPARTED") return false;
  const from = trip.status === "COMPLETED" ? trip.returnedAt : null;
  if (!from) return false;
  return now.getTime() - from.getTime() > dueHours * 3_600_000;
}

/** Milestone 61: the owner of a hired truck is paid the hire, so its driver gets no allowance from us. Fuel and assistants are unchanged. */
export const HIRED_NO_DRIVER_ALLOWANCE = "This trip uses a hired truck: the driver gets no allowance (the hire covers it). Assistants and fuel are recorded as usual.";
