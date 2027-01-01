import { Prisma } from "@prisma/client";
import type { ContributionResult, LineContribution, TripContribution } from "@/lib/contribution/core";

/**
 * Milestone 93 -- who and what made or lost money, all by the one contribution (lib/contribution/core.ts). Pure.
 *
 * Every table is built from the same lines: those of the trips whose costs are all known. So trips, routes, customers,
 * products and orders each add up to the same total, and that total is the contribution shown on the Director's page.
 * What is not known yet is not left out in silence: `missingCosts` lists it, the most sales first.
 */
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const money = (v: Prisma.Decimal) => Number(v.toFixed(2));
const percentOf = (part: Prisma.Decimal, whole: Prisma.Decimal) => (whole.isZero() ? null : Number(part.dividedBy(whole).times(100).toFixed(1)));

export type TripFacts = { tripId: string; corridorId: string | null; corridorName: string | null };
export type Result = { key: string; label: string; orders: number; trips: number; sales: number; purchase: number; thrown: number; tripCost: number; contribution: number; /** Contribution as a share of sales; null when nothing was sold. */ percent: number | null };
export type ProductResult = Result & { productId: string | null; unit: string; quantity: number; /** Per unit, averaged by quantity; null when nothing was accepted. */ sellsAt: number | null; buysAt: number | null };
export type OrderResult = Result & { orderId: string; tripId: string; tripReference: string; customerId: string; customer: string; productIds: string[]; corridorKey: string };

export const NO_ROUTE = "none";

type Sum = { label: string; orders: Set<string>; trips: Set<string>; sales: Prisma.Decimal; purchase: Prisma.Decimal; thrown: Prisma.Decimal; tripCost: Prisma.Decimal };

/** Lines whose trip is complete. Every figure of these lines is known. */
export function knownLines(r: Pick<ContributionResult, "trips" | "lines">): LineContribution[] {
  const complete = new Set(r.trips.filter((t) => t.status === "COMPLETE").map((t) => t.tripId));
  return r.lines.filter((l) => complete.has(l.tripId));
}

function sumBy(lines: readonly LineContribution[], of: (l: LineContribution) => { key: string; label: string }): Map<string, Sum> {
  const map = new Map<string, Sum>();
  for (const l of lines) {
    const { key, label } = of(l);
    let s = map.get(key);
    if (!s) map.set(key, (s = { label, orders: new Set(), trips: new Set(), sales: D(0), purchase: D(0), thrown: D(0), tripCost: D(0) }));
    s.orders.add(l.orderId);
    s.trips.add(l.tripId);
    s.sales = s.sales.plus(l.sales!);
    s.purchase = s.purchase.plus(l.purchase!);
    s.thrown = s.thrown.plus(l.writeOff!);
    s.tripCost = s.tripCost.plus(l.tripShare!);
  }
  return map;
}

const resultOf = (key: string, s: Sum): Result => {
  const left = s.sales.minus(s.purchase).minus(s.thrown).minus(s.tripCost);
  return { key, label: s.label, orders: s.orders.size, trips: s.trips.size, sales: money(s.sales), purchase: money(s.purchase), thrown: money(s.thrown), tripCost: money(s.tripCost), contribution: money(left), percent: percentOf(left, s.sales) };
};

/** Lowest first: what loses money is what needs a decision. */
const lowestFirst = <T extends Result>(rows: T[]) => rows.sort((a, b) => a.contribution - b.contribution || a.label.localeCompare(b.label));
const productKey = (l: LineContribution) => `${l.productId ?? l.productName.trim().toUpperCase()}|${l.unit.trim().toUpperCase()}`;

export type Results = { trips: Result[]; routes: Result[]; customers: Result[]; products: ProductResult[]; orders: OrderResult[] };

export function buildResults(r: ContributionResult, facts: readonly TripFacts[]): Results {
  const lines = knownLines(r);
  const factOf = new Map(facts.map((f) => [f.tripId, f]));
  const refOf = new Map(r.trips.map((t) => [t.tripId, t.reference]));
  const routeOf = (tripId: string) => { const f = factOf.get(tripId); return { key: f?.corridorId ?? NO_ROUTE, label: f?.corridorName ?? "No route on the trip" }; };
  const rows = (of: (l: LineContribution) => { key: string; label: string }) => lowestFirst([...sumBy(lines, of)].map(([key, s]) => resultOf(key, s)));

  const products = new Map<string, { productId: string | null; unit: string; quantity: Prisma.Decimal }>();
  const orders = new Map<string, { first: LineContribution; productIds: Set<string> }>();
  for (const l of lines) {
    const p = products.get(productKey(l)) ?? { productId: l.productId, unit: l.unit.trim().toUpperCase(), quantity: D(0) };
    p.quantity = p.quantity.plus(l.quantity);
    products.set(productKey(l), p);
    const o = orders.get(`${l.tripId}|${l.orderId}`) ?? { first: l, productIds: new Set<string>() };
    o.productIds.add(productKey(l));
    orders.set(`${l.tripId}|${l.orderId}`, o);
  }
  const productSums = sumBy(lines, (l) => ({ key: productKey(l), label: l.productName }));
  return {
    trips: rows((l) => ({ key: l.tripId, label: refOf.get(l.tripId) ?? "" })),
    routes: rows((l) => routeOf(l.tripId)),
    customers: rows((l) => ({ key: l.customerId, label: l.customerName })),
    products: lowestFirst([...productSums].map(([key, s]): ProductResult => {
      const p = products.get(key)!;
      const each = (v: Prisma.Decimal) => (p.quantity.isZero() ? null : money(v.dividedBy(p.quantity)));
      return { ...resultOf(key, s), productId: p.productId, unit: p.unit, quantity: Number(p.quantity), sellsAt: each(s.sales), buysAt: each(s.purchase) };
    })),
    orders: lowestFirst([...sumBy(lines, (l) => ({ key: `${l.tripId}|${l.orderId}`, label: l.reference }))].map(([key, s]): OrderResult => {
      const { first, productIds } = orders.get(key)!;
      return { ...resultOf(key, s), orderId: first.orderId, tripId: first.tripId, tripReference: refOf.get(first.tripId) ?? "", customerId: first.customerId, customer: first.customerName, productIds: [...productIds], corridorKey: routeOf(first.tripId).key };
    })),
  };
}

export type MissingProduct = { key: string; productId: string | null; product: string; unit: string; reason: string; lines: number; trips: number; /** Sales on the lines that wait for this. */ sales: number };
export type MissingCosts = { products: MissingProduct[]; trips: { tripId: string; reference: string; date: string; orders: number; sales: number; reason: string }[] };

/** What to fill in, the most sales first: products without a price or a purchase cost, and trips without a cost. */
export function missingCosts(r: ContributionResult): MissingCosts {
  const salesOf = new Map<string, Prisma.Decimal>();
  for (const l of r.lines) { const k = `${l.orderId}|${productKey(l)}`; salesOf.set(k, (salesOf.get(k) ?? D(0)).plus(l.sales ?? 0)); }
  const map = new Map<string, MissingProduct & { on: Set<string>; seen: Set<string> }>();
  for (const t of r.trips) {
    for (const f of t.fixes) {
      const key = `${f.productId ?? f.productName.trim().toUpperCase()}|${f.unit.trim().toUpperCase()}`;
      const reason = f.missingPrice ? (f.missingCost ? "No price and no purchase cost" : "No price on the order") : (f.costReason ?? "No purchase cost");
      const m = map.get(`${key}|${reason}`) ?? { key: `${key}|${reason}`, productId: f.productId, product: f.productName, unit: f.unit, reason, lines: 0, trips: 0, sales: 0, on: new Set<string>(), seen: new Set<string>() };
      m.lines += 1;
      m.on.add(t.tripId);
      const k = `${f.orderId}|${key}`;
      if (!m.seen.has(k)) { m.seen.add(k); m.sales = money(D(m.sales).plus(salesOf.get(k) ?? 0)); }
      map.set(`${key}|${reason}`, m);
    }
  }
  return {
    products: [...map.values()].map((m): MissingProduct => ({ key: m.key, productId: m.productId, product: m.product, unit: m.unit, reason: m.reason, lines: m.lines, trips: m.on.size, sales: m.sales })).sort((a, b) => b.sales - a.sales || b.lines - a.lines || a.product.localeCompare(b.product)),
    trips: r.trips.filter((t) => t.status === "NOT_COMPUTED").map((t) => ({ tripId: t.tripId, reference: t.reference, date: t.date, orders: t.orders, sales: Number(t.tsp), reason: t.tripCost === null && t.orders > 0 ? "No trip cash or truck hire recorded" : (t.note ?? "Not known") })).sort((a, b) => b.sales - a.sales),
  };
}

export type Finding = { key: string; title: string; detail: string; action: string; href: string; amount: number };
export type Tab = "overview" | "trips" | "customers" | "products" | "orders" | "costs" | "missing";

const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const add = (rows: readonly Result[], of: (r: Result) => number) => money(rows.reduce((s, r) => s.plus(of(r)), D(0)));

/**
 * What to decide, from the results alone; nothing under a dollar. Each finding is a different question, so their amounts are not added together:
 * an order that lost money is also in its customer's and its product's result.
 */
export function findings(results: Results, link: (tab: Tab, extra?: Record<string, string>) => string): Finding[] {
  const out: Finding[] = [];
  const losing = <T extends Result>(rows: readonly T[]) => rows.filter((r) => r.contribution < 0);
  const below = results.products.filter((p) => p.sellsAt !== null && p.buysAt !== null && p.purchase > p.sales);
  if (below.length > 0) out.push({ key: "below", title: `${n(below.length, "product")} sold for less than ${below.length === 1 ? "it" : "they"} cost to buy`, detail: `Most on ${[...below].sort((a, b) => b.purchase - b.sales - (a.purchase - a.sales))[0]!.label}. This is before any trip cost.`, action: "Raise the price or check the purchase cost.", href: link("products"), amount: add(below, (p) => p.purchase - p.sales) });
  // The goods paid for themselves, the stop did not: that is a matter of drop size, not of price.
  const small = results.orders.filter((o) => o.contribution < 0 && o.sales - o.purchase - o.thrown >= 0);
  if (small.length > 0) out.push({ key: "small", title: `${n(small.length, "order")} did not pay for ${small.length === 1 ? "its" : "their"} share of the trip`, detail: `The goods were sold above cost, but the average order was only $${money(D(add(small, (o) => o.sales)).dividedBy(small.length)).toFixed(2)}.`, action: "Combine drops or agree a minimum order.", href: link("orders", { only: "loss" }), amount: -add(small, (o) => o.contribution) });
  const customers = losing(results.customers);
  if (customers.length > 0) out.push({ key: "customers", title: `${n(customers.length, "customer")} cost more than ${customers.length === 1 ? "it" : "they"} brought in`, detail: `Worst: ${customers[0]!.label}.`, action: "Review the price list or the delivery days.", href: link("customers"), amount: -add(customers, (c) => c.contribution) });
  const routes = losing(results.routes).filter((r) => r.key !== NO_ROUTE);
  if (routes.length > 0) out.push({ key: "routes", title: `${n(routes.length, "route")} lost money`, detail: `Worst: ${routes[0]!.label}, ${n(routes[0]!.trips, "trip")}.`, action: "Fill the truck more or go less often.", href: link("trips"), amount: -add(routes, (r) => r.contribution) });
  const thrown = add(results.products, (p) => p.thrown);
  if (thrown > 0) { const worst = [...results.products].sort((a, b) => b.thrown - a.thrown)[0]!; out.push({ key: "thrown", title: "Rejected goods were thrown away", detail: `At purchase cost. Most on ${worst.label}.`, action: "Check quality before loading.", href: "/lost-sales?tab=returns&show=thrown", amount: thrown }); }
  return out.filter((f) => f.amount >= 1).sort((a, b) => b.amount - a.amount);
}

export type ContributionWeek = { week: string; sales: number; contribution: number | null; /** Trips that left, and those with every cost known. */ trips: number; known: number };

/** By the Monday of the departure. A week without one known trip has no figure; it is not a week of zero. */
export function contributionWeeks(trips: readonly TripContribution[], weeks: readonly string[], mondayOf: (day: string) => string): ContributionWeek[] {
  return weeks.map((week) => {
    const own = trips.filter((t) => mondayOf(t.date) === week);
    const known = own.filter((t) => t.status === "COMPLETE");
    const sum = (of: (t: TripContribution) => string | null) => money(known.reduce((s, t) => s.plus(of(t) ?? 0), D(0)));
    return { week, sales: sum((t) => t.tsp), contribution: known.length === 0 ? null : sum((t) => t.contribution), trips: own.length, known: known.length };
  });
}
