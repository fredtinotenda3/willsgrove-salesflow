import { Prisma } from "@prisma/client";
import { bucketKeyForDate, bucketLabelForKey, type LostSalesAnalyticsPeriod } from "@/lib/lost-sales/analytics-validation";

/**
 * Milestone 96 -- trips and delivery: did the goods arrive, on time and accepted, and what did the trips cost. Pure.
 *
 * Everything belongs to the day the goods LEFT. Left is not delivered, and delivered is not accepted: an order counts as
 * delivered only when its delivery was recorded, and as accepted in full only when nothing came back. What is not known
 * (no delivery recorded, no price, no trip cost) is counted and said, never taken as zero.
 */
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const cents = (v: number) => Math.round(v * 100) / 100;
const total = <T,>(rows: readonly T[], of: (r: T) => number | null) => cents(rows.reduce<Prisma.Decimal>((s, r) => s.plus(of(r) ?? 0), D(0)).toNumber());
/** Whole days from one date to another, both YYYY-MM-DD. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const percent = (part: number, whole: number) => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10);

/** Left longer ago than this with no delivery recorded: the limit of the Director's page ("Out for delivery"). */
export const OUT_LATE_DAYS = 2;

// ------------------------------------------------------------ deliveries

export type DeliveryFact = {
  id: string; orderId: string; reference: string; customerId: string; customer: string; tripId: string | null; tripReference: string | null;
  /** Harare days. `recorded` is when the delivery was written down, which can be later than the delivery itself. */
  left: string; asked: string | null; recorded: string | null;
  /** More than OUT_LATE_DAYS since it left, still without a delivery. */ overdue: boolean;
  outcome: "ACCEPTED_IN_FULL" | "PARTIALLY_REJECTED" | "FULLY_REJECTED" | null;
  /** USD at the order price; null for another currency or a line without a price. */ value: number | null; rejected: number | null;
};
export type DeliveryState = "full" | "part" | "refused" | "out";
export const DELIVERY_STATES: Record<DeliveryState, string> = { full: "Accepted in full", part: "Some goods came back", refused: "Refused", out: "No delivery recorded" };
export const stateOf = (d: Pick<DeliveryFact, "outcome">): DeliveryState => (d.outcome === null ? "out" : d.outcome === "ACCEPTED_IN_FULL" ? "full" : d.outcome === "PARTIALLY_REJECTED" ? "part" : "refused");

/** On the day asked for or before. Null when nobody asked for a day, or the day is still to come and nothing is recorded. */
export function onTime(d: Pick<DeliveryFact, "asked" | "recorded">, today: string): boolean | null {
  if (!d.asked) return null;
  if (d.recorded) return d.recorded <= d.asked;
  return d.asked < today ? false : null;
}

export type DeliveryRow = DeliveryFact & { state: DeliveryState; days: number | null; onTime: boolean | null };
export type DeliveryGroup = { key: string; label: string; left: number; delivered: number; full: number; fullPercent: number | null; dated: number; onTime: number; onTimePercent: number | null; value: number; rejected: number };
export type DeliveryPoint = { bucket: string; label: string; full: number; part: number; refused: number; out: number };
export const SPEEDS = [{ key: "0", name: "The same day", to: 1 }, { key: "1", name: "The next day", to: 2 }, { key: "2", name: "After 2 days", to: 3 }, { key: "3", name: "After 3 days or more", to: Infinity }] as const;

export type DeliveryReport = DeliveryGroup & {
  part: number; refused: number; out: number; overdue: number; overdueValue: number; overdueOldest: number | null; unvalued: number; noTrip: number;
  speeds: { key: string; name: string; deliveries: number }[]; points: DeliveryPoint[]; customers: DeliveryGroup[]; rows: DeliveryRow[];
};

function group(key: string, label: string, rows: readonly DeliveryRow[]): DeliveryGroup {
  const delivered = rows.filter((r) => r.state !== "out");
  const full = delivered.filter((r) => r.state === "full").length;
  const dated = rows.filter((r) => r.onTime !== null);
  const kept = dated.filter((r) => r.onTime).length;
  return { key, label, left: rows.length, delivered: delivered.length, full, fullPercent: percent(full, delivered.length), dated: dated.length, onTime: kept, onTimePercent: percent(kept, dated.length), value: total(rows, (r) => r.value), rejected: total(rows, (r) => r.rejected) };
}

const groupsOf = <T,>(rows: readonly T[], keyOf: (r: T) => string) => { const map = new Map<string, T[]>(); for (const r of rows) map.set(keyOf(r), [...(map.get(keyOf(r)) ?? []), r]); return map; };

export function buildDeliveryReport(facts: readonly DeliveryFact[], f: { from: string; to: string; today: string }): DeliveryReport {
  const rows = facts.map((d): DeliveryRow => ({ ...d, state: stateOf(d), days: d.recorded ? daysBetween(d.left, d.recorded) : null, onTime: onTime(d, f.today) }));
  const count = (s: DeliveryState, of: readonly DeliveryRow[] = rows) => of.filter((r) => r.state === s).length;
  const overdue = rows.filter((r) => r.state === "out" && r.overdue);
  const length = daysBetween(f.from, f.to) + 1;
  const period: LostSalesAnalyticsPeriod = length <= 14 ? "day" : length <= 120 ? "week" : "month";
  const at = (day: string) => new Date(`${day}T00:00:00Z`);
  const buckets = new Set<string>();
  for (let i = 0; i < length; i += 1) buckets.add(bucketKeyForDate(new Date(at(f.from).getTime() + i * 86_400_000), period));
  const byBucket = groupsOf(rows, (r) => bucketKeyForDate(at(r.left), period));
  return {
    ...group("all", "All", rows),
    part: count("part"), refused: count("refused"), out: count("out"),
    overdue: overdue.length, overdueValue: total(overdue, (r) => r.value), overdueOldest: overdue.length > 0 ? Math.max(...overdue.map((r) => daysBetween(r.left, f.today))) : null,
    unvalued: rows.filter((r) => r.value === null).length, noTrip: rows.filter((r) => r.tripId === null).length,
    speeds: SPEEDS.map((s, i) => ({ key: s.key, name: s.name, deliveries: rows.filter((r) => r.days !== null && r.days < s.to && r.days >= (i === 0 ? 0 : SPEEDS[i - 1]!.to)).length })),
    points: [...buckets].map((bucket) => { const own = byBucket.get(bucket) ?? []; return { bucket, label: bucketLabelForKey(bucket, period), full: count("full", own), part: count("part", own), refused: count("refused", own), out: count("out", own) }; }),
    customers: [...groupsOf(rows, (r) => r.customerId)].map(([key, own]) => group(key, own[0]!.customer, own)).sort((a, b) => b.left - a.left || a.label.localeCompare(b.label)),
    rows: [...rows].sort((a, b) => Number(b.state === "out" && b.overdue) - Number(a.state === "out" && a.overdue) || b.left.localeCompare(a.left) || a.reference.localeCompare(b.reference)),
  };
}

// ----------------------------------------------------------------- trips

export type TripFact = {
  tripId: string; reference: string; left: string; routeId: string | null; route: string | null; vehicleId: string; truck: string; driverId: string; driver: string;
  orders: number; drops: number; /** USD the goods sold for, accepted or still on the way. */ value: number; /** False when a line has no price: `value` is then too low to compare a cost with. */ valueComplete: boolean;
  /** USD; null when none is recorded, or the reader may not see costs. */ cost: number | null; provisional: boolean;
  km: number | null; /** True when hired, null when nobody said. */ hired: boolean | null; fuelL100: number | null; fuelStandardL100: number | null;
};
export type TripGroup = { key: string; label: string; trips: number; orders: number; drops: number; value: number; ordersPerTrip: number; valuePerTrip: number;
  /** Over the trips whose cost and every price are known. */ counted: number; cost: number | null; costPerDrop: number | null; costPer100: number | null;
  km: number; costPerKm: number | null; fuelL100: number | null; fuelStandardL100: number | null };
export const NO_ROUTE = "none";

export function groupTrips(key: string, label: string, rows: readonly TripFact[]): TripGroup {
  const known = rows.filter((t) => t.cost !== null && t.valueComplete);
  const cost = known.length === 0 ? null : total(known, (t) => t.cost);
  const value = total(known, (t) => t.value), drops = known.reduce((s, t) => s + t.drops, 0);
  const driven = rows.filter((t) => t.cost !== null && t.km);
  const km = driven.reduce((s, t) => s + t.km!, 0);
  const fuel = rows.filter((t) => t.fuelL100 !== null);
  const standard = fuel.filter((t) => t.fuelStandardL100 !== null);
  const mean = (list: readonly TripFact[], of: (t: TripFact) => number | null) => cents(list.reduce((s, t) => s + of(t)!, 0) / list.length);
  return {
    key, label, trips: rows.length, orders: rows.reduce((s, t) => s + t.orders, 0), drops: rows.reduce((s, t) => s + t.drops, 0), value: total(rows, (t) => t.value),
    ordersPerTrip: rows.length === 0 ? 0 : Math.round((rows.reduce((s, t) => s + t.orders, 0) / rows.length) * 10) / 10, valuePerTrip: rows.length === 0 ? 0 : cents(total(rows, (t) => t.value) / rows.length),
    counted: known.length, cost, costPerDrop: cost === null || drops === 0 ? null : cents(cost / drops), costPer100: cost === null || value === 0 ? null : cents((cost / value) * 100),
    km: Math.round(rows.reduce((s, t) => s + (t.km ?? 0), 0)), costPerKm: km === 0 ? null : cents(total(driven, (t) => t.cost) / km),
    fuelL100: fuel.length === 0 ? null : mean(fuel, (t) => t.fuelL100), fuelStandardL100: standard.length === 0 || standard.length !== fuel.length ? null : mean(standard, (t) => t.fuelStandardL100),
  };
}

export type TripReport = { all: TripGroup; routes: TripGroup[]; trucks: (TripGroup & { hired: boolean | null })[]; drivers: TripGroup[]; /** Our trucks against hired ones. */ owners: TripGroup[]; rows: TripFact[]; noCost: number; noCostValue: number; /** One drop only. */ single: { trips: number; cost: number | null; value: number } };

export function buildTripReport(rows: readonly TripFact[]): TripReport {
  const by = (keyOf: (t: TripFact) => string, label: (t: TripFact) => string) => [...groupsOf(rows, keyOf)].map(([key, own]) => groupTrips(key, label(own[0]!), own)).sort((a, b) => b.trips - a.trips || a.label.localeCompare(b.label));
  const ownerOf = (t: TripFact) => (t.hired === null ? "unknown" : t.hired ? "hired" : "own");
  const noCost = rows.filter((t) => t.cost === null);
  const single = rows.filter((t) => t.drops === 1);
  const paid = single.filter((t) => t.cost !== null);
  return {
    all: groupTrips("all", "All", rows),
    routes: by((t) => t.routeId ?? NO_ROUTE, (t) => t.route ?? "No route on the trip"),
    trucks: by((t) => t.vehicleId, (t) => t.truck).map((g) => { const own = rows.filter((t) => t.vehicleId === g.key); return { ...g, hired: own.some((t) => t.hired) ? true : own.every((t) => t.hired === false) ? false : null }; }),
    drivers: by((t) => t.driverId, (t) => t.driver),
    owners: by(ownerOf, (t) => ({ hired: "Hired trucks", own: "Our trucks", unknown: "Not said whose truck" })[ownerOf(t)]),
    rows: [...rows].sort((a, b) => b.left.localeCompare(a.left) || a.reference.localeCompare(b.reference)),
    noCost: noCost.length, noCostValue: total(noCost, (t) => t.value),
    single: { trips: single.length, cost: paid.length === 0 ? null : total(paid, (t) => t.cost), value: total(single, (t) => t.value) },
  };
}

// ------------------------------------------------------------- trip cash

/** One trip that left in the period with cash handed out, or spend recorded; USD. */
export type CashFact = { tripId: string; reference: string; left: string; driver: string; truck: string; settled: boolean; given: number; spent: number; /** Part of `spent` with no receipt number and no photo. */ noReceipt: number; returned: number };
export type CashRow = CashFact & { state: "open" | "unlisted" | "listed"; /** Given and neither spent nor returned; below zero the crew paid themselves. Null while it cannot be known. */ difference: number | null };
export type CashReport = {
  rows: CashRow[]; open: { trips: number; given: number };
  /** Settled trips. given = returned + withReceipt + withoutReceipt + unlisted + missing - crewPaid, always. */
  settled: { trips: number; given: number; returned: number; withReceipt: number; withoutReceipt: number; unlisted: number; unlistedTrips: number; missing: number; missingTrips: number; crewPaid: number; crewPaidTrips: number };
};

/** A trip settled with no spend written down is not a shortfall: what the cash went on was never recorded. */
export function buildCashReport(facts: readonly CashFact[]): CashReport {
  const rows = facts.map((t): CashRow => {
    const left = cents(t.given - t.returned - t.spent);
    const state = !t.settled ? "open" : t.spent === 0 && left > 0 ? "unlisted" : "listed";
    return { ...t, state, difference: state === "listed" ? left : null };
  });
  const settled = rows.filter((r) => r.settled), open = rows.filter((r) => !r.settled && r.given > 0), unlisted = rows.filter((r) => r.state === "unlisted");
  const missing = rows.filter((r) => (r.difference ?? 0) > 0), crewPaid = rows.filter((r) => (r.difference ?? 0) < 0);
  return {
    rows: rows.sort((a, b) => Math.abs(b.difference ?? 0) - Math.abs(a.difference ?? 0) || b.left.localeCompare(a.left)),
    open: { trips: open.length, given: total(open, (r) => r.given) },
    settled: {
      trips: settled.length, given: total(settled, (r) => r.given), returned: total(settled, (r) => r.returned), withReceipt: total(settled, (r) => r.spent - r.noReceipt), withoutReceipt: total(settled, (r) => r.noReceipt),
      unlisted: total(unlisted, (r) => r.given - r.returned), unlistedTrips: unlisted.length, missing: total(missing, (r) => r.difference), missingTrips: missing.length, crewPaid: -total(crewPaid, (r) => r.difference) || 0, crewPaidTrips: crewPaid.length,
    },
  };
}

// -------------------------------------------------------- what to decide

export type Tab = "overview" | "deliveries" | "trips" | "costs" | "cash";
export type OpenCash = { trips: number; late: number; lateUsd: number; oldestDays: number | null };
export type Planned = { orders: number; value: number; oldest: string | null };
export type DeliveryFinding = { key: string; title: string; detail: string; action: string; href: string; amount: number };
const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The most money first, nothing under a dollar. Goods at their selling price and cash stand side by side, so they are never added. */
export function deliveryFindings(d: DeliveryReport | null, t: TripReport | null, c: CashReport | null, open: OpenCash | null, planned: Planned | null, link: (tab: Tab, extra?: Record<string, string>) => string): DeliveryFinding[] {
  const out: DeliveryFinding[] = [];
  if (d && d.overdue > 0) out.push({ key: "overdue", title: `${n(d.overdue, "order")} left more than ${OUT_LATE_DAYS} days ago with no delivery recorded`, detail: `The oldest left ${n(d.overdueOldest!, "day")} ago. Goods at order price.`, action: "Call the driver and record the delivery.", href: link("deliveries", { show: "overdue" }), amount: d.overdueValue });
  if (planned && planned.orders > 0) out.push({ key: "planned", title: `${n(planned.orders, "order")} should have left already`, detail: `Planned since ${planned.oldest}. Goods at order price.`, action: "Send the truck or plan a new day.", href: "/trips?status=PLANNED", amount: planned.value });
  if (d && d.rejected > 0) out.push({ key: "rejected", title: d.part + d.refused === 1 ? "Goods came back from 1 delivery" : `Goods came back from ${d.part + d.refused} deliveries`, detail: "At order price. A loss only when thrown away.", action: "Open each one to see the reason.", href: link("deliveries", { show: "back" }), amount: d.rejected });
  if (open && open.late > 0) out.push({ key: "unsettled", title: `${n(open.late, "trip")} back with cash not settled in time`, detail: `The oldest for ${n(open.oldestDays ?? 0, "day")}.`, action: "Settle the cash with the driver.", href: link("cash"), amount: open.lateUsd });
  if (c && c.settled.missing > 0) out.push({ key: "missing", title: `Cash not accounted for on ${n(c.settled.missingTrips, "settled trip")}`, detail: "Given out, and neither spent nor returned.", action: "Ask for the receipts or the cash.", href: link("cash", { show: "difference" }), amount: c.settled.missing });
  if (c && c.settled.unlisted > 0) out.push({ key: "unlisted", title: `${n(c.settled.unlistedTrips, "trip")} settled without saying what the cash went on`, detail: "The cost of these trips is the cash given, not what was spent.", action: "Write down the fuel, tolls and allowances.", href: link("cash", { show: "unlisted" }), amount: c.settled.unlisted });
  if (t && t.single.trips > 1 && t.single.cost !== null) out.push({ key: "single", title: `${n(t.single.trips, "trip")} went out for one drop only`, detail: `They carried goods of $${t.single.value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}. The amount is what the trips cost.`, action: "Join them with another drop on the same road.", href: link("trips", { show: "single" }), amount: t.single.cost });
  return out.filter((f) => f.amount >= 1).sort((a, b) => b.amount - a.amount);
}
