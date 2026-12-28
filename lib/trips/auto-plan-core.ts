import { Prisma } from "@prisma/client";
import type { TripExpenseCategoryValue } from "@/lib/trips/constants";
import type { AllowancePurpose } from "@/lib/trips/defaults-core";
import { suggestDieselLitres } from "@/lib/trips/despatch-core";
import { buildStandardCash, normaliseText, suggestRoutes, type RateView, type RouteView } from "@/lib/trips/rates-core";

/**
 * Milestone 69 -- trips made ready from the compared orders (pure; safe in client components).
 *
 * Orders become runs by delivery date and by the routes of their addresses. Routes that are driven together are one
 * run: when a corridor names both, or when past trips carried both. What a run costs is worked out from the truck:
 * our own takes fuel, tolls, meals and allowances; a hired one takes the hire, fuel and the assistants' allowance.
 * Whatever has no rate is listed as missing, never counted as zero.
 */
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export type RunOrder = { orderId: string; place: string; requestedDeliveryDate: string | null };
export type PastTrip = { id: string; reference: string; date: string; vehicleId: string; driverId: string; assistantId: string; secondAssistantId: string | null; corridorId: string | null; places: string[]; locationIds: string[] };
export type CorridorView = { id: string; name: string; description: string | null };
export type Run<T extends RunOrder = RunOrder> = { key: string; date: string; routeIds: string[]; orders: T[]; late: number };

export const routesOf = (routes: readonly RouteView[], places: readonly string[]) => suggestRoutes(routes, [...places]).routeIds;

/** The corridor whose name or description names the route, when exactly one does. */
export function corridorOfRoute(route: RouteView, corridors: readonly CorridorView[]): CorridorView | null {
  const hits = corridors.filter((c) => {
    const text = ` ${normaliseText(`${c.name} ${c.description ?? ""}`)} `;
    return route.matchTerms.some((t) => t && text.includes(` ${t} `));
  });
  return hits.length === 1 ? hits[0]! : null;
}

/** Two trips are a habit; the pair must also be the usual thing for the route that is driven less. */
const TOGETHER_MIN = 2;

/** Route id -> the name of its group. Routes in one group belong on one run. */
export function groupRoutes(routes: readonly RouteView[], corridors: readonly CorridorView[], past: readonly PastTrip[]): Map<string, string> {
  const parent = new Map(routes.map((r) => [r.id, r.id]));
  const root = (id: string): string => (parent.get(id) === id ? id : root(parent.get(id)!));
  const join = (a: string, b: string) => {
    const [x, y] = [root(a), root(b)].sort();
    parent.set(y!, x!);
  };
  const byCorridor = new Map<string, string>();
  for (const r of routes) {
    const c = corridorOfRoute(r, corridors);
    if (!c) continue;
    if (byCorridor.has(c.id)) join(byCorridor.get(c.id)!, r.id);
    else byCorridor.set(c.id, r.id);
  }
  const alone = new Map<string, number>();
  const pairs = new Map<string, number>();
  for (const t of past) {
    const ids = routesOf(routes, t.places).sort();
    for (const [i, a] of ids.entries()) {
      alone.set(a, (alone.get(a) ?? 0) + 1);
      for (const b of ids.slice(i + 1)) pairs.set(`${a}|${b}`, (pairs.get(`${a}|${b}`) ?? 0) + 1);
    }
  }
  for (const [pair, n] of pairs) {
    const [a, b] = pair.split("|") as [string, string];
    if (n >= TOGETHER_MIN && n * 2 >= Math.min(alone.get(a)!, alone.get(b)!)) join(a, b);
  }
  return new Map(routes.map((r) => [r.id, root(r.id)]));
}

/** Orders due today, overdue or without a date leave today. Orders whose address matches no route are kept apart. */
export function buildRuns<T extends RunOrder>(orders: readonly T[], routes: readonly RouteView[], groups: ReadonlyMap<string, string>, today: string, limit = 30): Run<T>[] {
  const runs = new Map<string, Run<T>[]>();
  for (const o of orders) {
    const date = o.requestedDeliveryDate !== null && o.requestedDeliveryDate > today ? o.requestedDeliveryDate : today;
    const routeIds = routesOf(routes, [o.place]);
    const group = [...new Set(routeIds.map((id) => groups.get(id) ?? id))].sort().join("+");
    const key = `${date}|${group}`;
    const list = runs.get(key) ?? [];
    let run = list.at(-1);
    if (!run || run.orders.length >= limit) {
      run = { key: `${key}|${list.length}`, date, routeIds: [], orders: [], late: 0 };
      list.push(run);
      runs.set(key, list);
    }
    run.orders.push(o);
    run.routeIds = [...new Set([...run.routeIds, ...routeIds])];
    if (o.requestedDeliveryDate !== null && o.requestedDeliveryDate < today) run.late += 1;
  }
  return [...runs.values()].flat().sort((a, b) => a.date.localeCompare(b.date) || Number(a.routeIds.length === 0) - Number(b.routeIds.length === 0) || b.orders.length - a.orders.length);
}

export type CrewIdea = { vehicleId: string; driverId: string; assistantId: string; secondAssistantId: string | null; from: string };

/** The truck and crew of the latest trip on these routes, leaving out trucks already in use. */
export function suggestCrew(routeIds: readonly string[], routes: readonly RouteView[], past: readonly PastTrip[], busy: ReadonlySet<string>): CrewIdea | null {
  if (routeIds.length === 0) return null;
  const t = [...past].sort((a, b) => b.date.localeCompare(a.date)).find((p) => !busy.has(p.vehicleId) && routesOf(routes, p.places).some((r) => routeIds.includes(r)));
  return t ? { vehicleId: t.vehicleId, driverId: t.driverId, assistantId: t.assistantId, secondAssistantId: t.secondAssistantId, from: t.reference } : null;
}

export type RunCashLine = { key: string; purpose: TripExpenseCategoryValue; label: string; amount: string; receivedById: string | null; standardRateId?: string; standardQuantity?: string };
export type RunCash = { lines: RunCashLine[]; litres: string | null; missing: string[] };

/** What a hired truck's crew does not get from us: the hire covers it. */
export const NOT_FOR_HIRED: ReadonlySet<TripExpenseCategoryValue> = new Set(["DRIVER_ALLOWANCE", "TOLLS", "MEALS", "ACCOMMODATION"]);

export function runCash(args: { routeIds: readonly string[]; routes: readonly RouteView[]; rates: readonly RateView[]; day: string; hired: boolean; fuelPrice: string | null; allowances: ReadonlyMap<AllowancePurpose, string>; driverId: string | null; assistantIds: readonly string[] }): RunCash {
  const lines: RunCashLine[] = [];
  const missing: string[] = [];
  const diesel = suggestDieselLitres(args.routes, args.routeIds);
  if (args.routeIds.length === 0) missing.push("No route matches these addresses, so fuel and tolls are not worked out.");
  else if (!diesel) missing.push("No diesel litres are set on this route.");
  if (!args.fuelPrice) missing.push("No diesel price is set.");
  if (diesel && args.fuelPrice) lines.push({ key: "FUEL", purpose: "FUEL", label: `Fuel: ${Number(diesel.litres)} L x ${args.fuelPrice}`, amount: D(diesel.litres).times(args.fuelPrice).toFixed(2), receivedById: args.driverId });
  if (!args.hired) {
    const standard = buildStandardCash({ routeIds: args.routeIds, routes: args.routes, rates: args.rates, day: args.day, meals: "TEAM_MEALS", nights: 0 });
    for (const l of standard.lines) lines.push({ key: l.rateId, purpose: l.category, label: l.category === "TOLLS" ? `Tolls${l.routeId ? `: ${args.routes.find((r) => r.id === l.routeId)?.name ?? ""}` : ""}` : "Meals", amount: l.amount, receivedById: args.driverId, standardRateId: l.rateId, standardQuantity: String(l.quantity) });
    missing.push(...standard.missing);
    const driver = args.allowances.get("DRIVER_ALLOWANCE");
    if (driver) lines.push({ key: "DRIVER_ALLOWANCE", purpose: "DRIVER_ALLOWANCE", label: "Driver allowance", amount: driver, receivedById: args.driverId });
    else missing.push("No driver allowance is set.");
  }
  const assistant = args.allowances.get("ASSISTANT_ALLOWANCE");
  if (!assistant) missing.push("No assistant allowance is set.");
  else args.assistantIds.forEach((id, i) => lines.push({ key: `ASSISTANT_ALLOWANCE:${i}`, purpose: "ASSISTANT_ALLOWANCE", label: args.assistantIds.length > 1 ? `Assistant ${i + 1} allowance` : "Assistant allowance", amount: assistant, receivedById: id }));
  return { lines, litres: diesel?.litres ?? null, missing };
}

/** The corridor for a trip: the one past trips to these places used most, else the only one its routes name. */
export function pickCorridor(args: { places: readonly string[]; locationIds: readonly string[]; routes: readonly RouteView[]; corridors: readonly CorridorView[]; past: readonly PastTrip[] }): { corridorId: string; because: string } | null {
  const active = new Set(args.corridors.map((c) => c.id));
  const votes = new Map<string, number>();
  for (const t of args.past) if (t.corridorId && active.has(t.corridorId) && t.locationIds.some((l) => args.locationIds.includes(l))) votes.set(t.corridorId, (votes.get(t.corridorId) ?? 0) + 1);
  const best = [...votes].sort((a, b) => b[1] - a[1]);
  if (best[0] && best[0][1] !== best[1]?.[1]) return { corridorId: best[0][0], because: "earlier trips to these places" };
  const named = new Set(routesOf(args.routes, args.places).flatMap((id) => corridorOfRoute(args.routes.find((r) => r.id === id)!, args.corridors)?.id ?? []));
  return named.size === 1 ? { corridorId: [...named][0]!, because: "the route it names" } : null;
}
