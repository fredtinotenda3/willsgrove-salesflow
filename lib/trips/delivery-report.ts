import "server-only";
import { Prisma } from "@prisma/client";
import { addDays, localDate, startOfLocalDay } from "@/lib/director/period";
import { parseReportFilters } from "@/lib/insights/report";
import { isValidId } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { loadEconomics } from "@/lib/profitability/queries";
import { computeCashPosition, deriveAdvanceState } from "@/lib/trips/cash";
import { listUnsettledAdvances } from "@/lib/trips/queries";
import { OUT_LATE_DAYS, buildCashReport, buildDeliveryReport, buildTripReport, groupTrips, type CashFact, type CashReport, type DeliveryFact, type DeliveryReport, type OpenCash, type Planned, type TripFact, type TripGroup, type TripReport } from "./delivery-report-core";

/**
 * Milestone 96 -- reads what the Trips and delivery report shows, for goods that left in one period (Harare dates,
 * inclusive) and the same number of days before. Trip figures come from the trip economics, so a trip costs here what it
 * costs on Profitability. `withCost` only for people allowed to see costs; without it no trip cost leaves this file.
 */
export type DeliveryFilters = { from: string; to: string; routeId: string | null; vehicleId: string | null };
export type Costs = { total: number; rows: { category: string; amount: number; percent: number }[] };
export type DeliveryReportData = {
  deliveries: (DeliveryReport & { truncated: boolean; before: { left: number; fullPercent: number | null; onTimePercent: number | null } }) | null;
  trips: (TripReport & { truncated: boolean; before: TripGroup; costs: Costs | null }) | null;
  cash: (CashReport & { otherCurrency: number }) | null;
  /** The position now, whatever the period: cash not settled, and orders planned for a day that has passed. */
  open: (OpenCash & { dueHours: number; rows: Awaited<ReturnType<typeof listUnsettledAdvances>>["rows"] }) | null;
  planned: Planned | null;
  failed: string[];
};

const MAX_DELIVERIES = 20_000;
const USD = "USD";

export function parseDeliveryFilters(get: (key: string) => string | null | undefined, now: Date): DeliveryFilters {
  // Links made before this report used other names for the dates.
  const { from, to } = parseReportFilters((key) => get(key) || (key === "from" ? get("dateFrom") : key === "to" ? get("dateTo") : undefined), now);
  const id = (key: string) => { const v = get(key) ?? ""; return isValidId(v) ? v : null; };
  return { from, to, routeId: id("route"), vehicleId: id("truck") };
}

export async function deliveryChoices() {
  const [routes, trucks] = await Promise.all([
    prisma.corridor.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.vehicle.findMany({ where: { isDemo: false, trips: { some: {} } }, orderBy: { registrationNumber: "asc" }, select: { id: true, registrationNumber: true } }),
  ]);
  return { routes, trucks };
}

const tripScope = (f: DeliveryFilters): Prisma.TripWhereInput => ({ ...(f.routeId ? { corridorId: f.routeId } : {}), ...(f.vehicleId ? { vehicleId: f.vehicleId } : {}) });
const scoped = (f: DeliveryFilters) => Boolean(f.routeId || f.vehicleId);
const range = (from: string, to: string) => ({ gte: startOfLocalDay(from), lt: startOfLocalDay(addDays(to, 1)) });
const cents = (d: Prisma.Decimal) => Number(d.toFixed(2));
type PricedLine = { dispatchedQuantity: Prisma.Decimal; orderLine: { approvedUnitPrice: Prisma.Decimal | null; customerUnitPrice: Prisma.Decimal | null } };
const priceOf = (l: PricedLine) => l.orderLine.approvedUnitPrice ?? l.orderLine.customerUnitPrice;
/** Null unless every line has a price in USD: a part of the value would read as the whole. */
function valueOf<T extends PricedLine>(currency: string, lines: readonly T[], quantity: (l: T) => Prisma.Decimal): number | null {
  if (currency !== USD || lines.some((l) => priceOf(l) === null)) return null;
  return cents(lines.reduce<Prisma.Decimal>((s, l) => s.plus(quantity(l).times(priceOf(l)!)), new Prisma.Decimal(0)));
}

async function loadDeliveries(f: DeliveryFilters, now: Date) {
  const found = await prisma.dispatchRecord.findMany({
    where: {
      isDemo: false, status: { in: ["DEPARTED", "DELIVERED"] }, order: { isDemo: false },
      // A customer who collects has no departure: the goods left when the delivery was recorded.
      OR: [{ departedAt: range(f.from, f.to) }, { departedAt: null, deliveryRecord: { recordedAt: range(f.from, f.to) } }],
      ...(scoped(f) ? { trip: tripScope(f) } : {}),
    },
    orderBy: [{ departedAt: "desc" }, { id: "asc" }],
    take: MAX_DELIVERIES + 1,
    select: {
      id: true, departedAt: true, trip: { select: { id: true, reference: true } },
      order: { select: { id: true, reference: true, currency: true, requestedDeliveryDate: true, customer: { select: { id: true, name: true } } } },
      deliveryRecord: { select: { outcome: true, recordedAt: true } },
      lines: { select: { dispatchedQuantity: true, orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true } }, deliveryLine: { select: { rejectedQuantity: true } } } },
    },
  });
  const late = now.getTime() - OUT_LATE_DAYS * 86_400_000;
  const facts = found.slice(0, MAX_DELIVERIES).map((d): DeliveryFact => {
    const left = (d.departedAt ?? d.deliveryRecord!.recordedAt);
    return {
      id: d.id, orderId: d.order.id, reference: d.order.reference, customerId: d.order.customer.id, customer: d.order.customer.name, tripId: d.trip?.id ?? null, tripReference: d.trip?.reference ?? null,
      left: localDate(left), asked: d.order.requestedDeliveryDate?.toISOString().slice(0, 10) ?? null, recorded: d.deliveryRecord ? localDate(d.deliveryRecord.recordedAt) : null,
      overdue: d.deliveryRecord === null && left.getTime() < late, outcome: d.deliveryRecord?.outcome ?? null,
      value: valueOf(d.order.currency, d.lines, (l) => l.dispatchedQuantity), rejected: d.deliveryRecord ? valueOf(d.order.currency, d.lines, (l) => l.deliveryLine?.rejectedQuantity ?? new Prisma.Decimal(0)) : null,
    };
  });
  return { ...buildDeliveryReport(facts, { from: f.from, to: f.to, today: localDate(now) }), truncated: found.length > MAX_DELIVERIES };
}

async function loadTrips(f: DeliveryFilters, withCost: boolean) {
  const econ = await loadEconomics({ from: startOfLocalDay(f.from), to: startOfLocalDay(addDays(f.to, 1)), includeDemo: false });
  const own = econ.trips.filter((t) => (!f.routeId || t.corridorId === f.routeId) && (!f.vehicleId || t.vehicleId === f.vehicleId));
  const ids = own.map((t) => t.tripId);
  const more = new Map((await prisma.trip.findMany({ where: { id: { in: ids } }, select: { id: true, departedAt: true, vehicle: { select: { isHired: true } }, costLines: { where: { voidedAt: null, category: "VEHICLE_HIRE" }, select: { id: true }, take: 1 } } })).map((t) => [t.id, t]));
  const rows = own.map((t): TripFact => {
    const m = more.get(t.tripId);
    return {
      tripId: t.tripId, reference: t.reference, left: m?.departedAt ? localDate(m.departedAt) : t.date, routeId: t.corridorId, route: t.corridorName, vehicleId: t.vehicleId, truck: t.vehicleLabel, driverId: t.driverId, driver: t.driverName,
      orders: t.orders + t.excludedOrders, drops: t.drops, value: Number(t.sales), valueComplete: t.missingPriceOrders === 0 && t.excludedOrders === 0,
      cost: withCost && t.cost !== null ? Number(t.cost) : null, provisional: t.provisional, km: t.km,
      hired: m && m.costLines.length > 0 ? true : (m?.vehicle.isHired ?? null), fuelL100: t.fuelL100, fuelStandardL100: t.fuelStandardL100,
    };
  });
  const mine = new Set(ids);
  const parts = new Map<string, Prisma.Decimal>();
  for (const b of econ.costBreakdown) if (mine.has(b.tripId)) parts.set(b.category, (parts.get(b.category) ?? new Prisma.Decimal(0)).plus(b.amount));
  const all = [...parts.values()].reduce<Prisma.Decimal>((s, v) => s.plus(v), new Prisma.Decimal(0));
  const costs: Costs | null = withCost ? { total: cents(all), rows: [...parts].map(([category, v]) => ({ category, amount: cents(v), percent: all.isZero() ? 0 : Number(v.dividedBy(all).times(100).toFixed(1)) })).sort((a, b) => b.amount - a.amount) } : null;
  return { rows, truncated: econ.truncated, costs };
}

async function loadCash(f: DeliveryFilters) {
  const trips = await prisma.trip.findMany({
    where: { isDemo: false, departedAt: range(f.from, f.to), status: { notIn: ["PLANNED", "CANCELLED"] }, ...tripScope(f) },
    orderBy: [{ departedAt: "desc" }, { id: "asc" }], take: 2000,
    select: {
      id: true, reference: true, status: true, departedAt: true, driver: { select: { name: true } }, vehicle: { select: { registrationNumber: true } },
      cashAdvances: { select: { currency: true, amount: true, voidedAt: true, approvalRequestId: true } },
      settlement: { select: { lines: { select: { currency: true, amount: true, paymentMethod: true, receiptReference: true, _count: { select: { attachments: true } } } }, cashReturns: { select: { currency: true, amount: true } } } },
    },
  });
  const requests = [...new Set(trips.flatMap((t) => t.cashAdvances.flatMap((a) => a.approvalRequestId ?? [])))];
  const approval = new Map((requests.length ? await prisma.approvalRequest.findMany({ where: { id: { in: requests } }, select: { id: true, status: true } }) : []).map((a) => [a.id, a.status as string]));
  let otherCurrency = 0;
  const facts = trips.flatMap((t): CashFact[] => {
    const spend = t.settlement?.lines ?? [];
    const position = computeCashPosition({ advances: t.cashAdvances.map((a) => ({ ...a, state: deriveAdvanceState(a, a.approvalRequestId ? (approval.get(a.approvalRequestId) ?? null) : null) })), spend, returns: t.settlement?.cashReturns ?? [] });
    if (position.some((p) => p.currency !== USD && Number(p.advanceIssued) > 0)) otherCurrency += 1;
    const usd = position.find((p) => p.currency === USD);
    if (!usd || (Number(usd.advanceIssued) === 0 && Number(usd.cashSpent) === 0)) return [];
    const bare = spend.filter((l) => l.currency === USD && l.paymentMethod === "CASH" && !l.receiptReference && l._count.attachments === 0);
    return [{
      tripId: t.id, reference: t.reference, left: localDate(t.departedAt!), driver: t.driver.name, truck: t.vehicle.registrationNumber, settled: t.status === "SETTLED",
      given: Number(usd.advanceIssued), spent: Number(usd.cashSpent), noReceipt: cents(bare.reduce<Prisma.Decimal>((s, l) => s.plus(l.amount), new Prisma.Decimal(0))), returned: Number(usd.cashReturned),
    }];
  });
  return { ...buildCashReport(facts), otherCurrency };
}

async function loadOpenCash() {
  const open = await listUnsettledAdvances();
  const late = open.rows.filter((r) => r.overdue);
  const hours = late.flatMap((r) => r.ageHours ?? []);
  return { trips: open.rows.length, late: late.length, lateUsd: cents(late.flatMap((r) => r.issued).filter((i) => i.currency === USD).reduce<Prisma.Decimal>((s, i) => s.plus(i.amount), new Prisma.Decimal(0))), oldestDays: hours.length > 0 ? Math.floor(Math.max(...hours) / 24) : null, dueHours: open.dueHours, rows: open.rows };
}

async function loadPlanned(now: Date): Promise<Planned> {
  const before = { lt: startOfLocalDay(localDate(now)) };
  const found = await prisma.dispatchRecord.findMany({
    where: { isDemo: false, status: "PLANNED", order: { isDemo: false }, OR: [{ plannedDepartureAt: before }, { plannedDepartureAt: null, trip: { plannedDepartureAt: before } }] },
    take: 2000,
    select: { plannedDepartureAt: true, trip: { select: { plannedDepartureAt: true } }, order: { select: { currency: true } }, lines: { select: { dispatchedQuantity: true, orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true } } } } },
  });
  const days = found.map((d) => localDate((d.plannedDepartureAt ?? d.trip!.plannedDepartureAt)!)).sort();
  return { orders: found.length, value: Math.round(found.reduce((s, d) => s + (valueOf(d.order.currency, d.lines, (l) => l.dispatchedQuantity) ?? 0), 0) * 100) / 100, oldest: days[0] ?? null };
}

export type Part = "deliveries" | "trips" | "cash" | "now";

/** Only the parts a tab shows are read. */
export async function getDeliveryReport(f: DeliveryFilters, now: Date, withCost: boolean, parts: readonly Part[] = ["deliveries", "trips", "cash", "now"]): Promise<DeliveryReportData> {
  const failed: string[] = [];
  const read = async <T,>(part: Part, what: string, from: () => Promise<T>): Promise<T | null> => {
    if (!parts.includes(part)) return null;
    try { return await from(); } catch (error) { console.error(`Trips and delivery report, ${what} failed:`, error); failed.push(what); return null; }
  };
  const days = Math.round((Date.parse(f.to) - Date.parse(f.from)) / 86_400_000) + 1;
  const prior = { ...f, from: addDays(f.from, -days), to: addDays(f.from, -1) };
  const [deliveries, trips, cash, open, planned] = await Promise.all([
    read("deliveries", "deliveries", async () => { const [d, b] = await Promise.all([loadDeliveries(f, now), loadDeliveries(prior, now)]); return { ...d, before: { left: b.left, fullPercent: b.fullPercent, onTimePercent: b.onTimePercent } }; }),
    read("trips", "trips", async () => { const [t, b] = await Promise.all([loadTrips(f, withCost), loadTrips(prior, withCost)]); return { ...buildTripReport(t.rows), truncated: t.truncated, costs: t.costs, before: groupTrips("before", "Before", b.rows) }; }),
    read("cash", "trip cash", () => loadCash(f)),
    read("now", "cash not settled", loadOpenCash),
    read("now", "planned trips", () => loadPlanned(now)),
  ]);
  return { deliveries, trips, cash, open, planned, failed };
}
