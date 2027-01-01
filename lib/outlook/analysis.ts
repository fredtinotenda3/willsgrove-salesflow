/**
 * Milestone 71 -- what the records say about the business: why invoiced sales changed, how much rests on a few
 * customers, how each customer is doing, what customers will probably order, and prices that look wrong. Pure.
 *
 * Every result says what it was calculated from. Nothing here claims a cause: it says where a change is, not why
 * people behaved as they did. Money of one currency only; quantities of one unit only.
 */
import { median, missWithin, forecastWeeks, NEXT_WEEK, type Forecast } from "./stats";

const DAY = 86_400_000;
const round = (n: number) => Math.round(n * 100) / 100;
const toDay = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
export const addDays = (iso: string, days: number) => new Date(toDay(iso) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((toDay(to) - toDay(from)) / DAY);
/** "20 Dec 2026" */
export const dayLabel = (iso: string) => new Date(toDay(iso)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** Monday of the week a day falls in. */
export function mondayOf(iso: string): string {
  return addDays(iso, -((new Date(toDay(iso)).getUTCDay() + 6) % 7));
}

export type SaleLine = { product: string; name: string; unit: string; quantity: number; net: number };
/** One SAP invoice with a proven net value. `lines` is empty when only the invoice's own net is known. */
export type Sale = { id: string; number: string; date: string; customerId: string | null; customer: string; net: number; lines: SaleLine[] };
export type DemandLine = { product: string; name: string; unit: string; quantity: number; value: number | null; missing: number; missingValue: number | null };
export type Demand = { id: string; date: string; customerId: string; customer: string; compared: boolean; lines: DemandLine[] };

/** One figure per complete week from the first week with a record up to, not including, the current week. */
export function weeklyTotals(rows: readonly { date: string; amount: number }[], today: string, notBefore: string): { week: string; amount: number }[] {
  const current = mondayOf(today);
  const totals = new Map<string, number>();
  for (const r of rows) {
    const week = mondayOf(r.date);
    if (week < current && week >= mondayOf(notBefore)) totals.set(week, (totals.get(week) ?? 0) + r.amount);
  }
  const first = [...totals.keys()].sort()[0];
  const out: { week: string; amount: number }[] = [];
  if (first) for (let week = first; week < current; week = addDays(week, 7)) out.push({ week, amount: round(totals.get(week) ?? 0) });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Why invoiced sales changed

export type ChangeRow = { key: string; name: string; before: number; now: number; change: number };
export type SalesChange = {
  before: { from: string; to: string; net: number; invoices: number };
  now: { from: string; to: string; net: number; invoices: number };
  change: number;
  percent: number | null;
  /** These five add up to `change` exactly. */
  parts: { quantity: number; price: number; started: number; stopped: number; notSplit: number };
  customers: ChangeRow[];
  products: ChangeRow[];
};

/** The last 4 complete weeks against the 4 before. Null unless records cover both. */
export function salesChange(sales: readonly Sale[], today: string): SalesChange | null {
  const end = addDays(mondayOf(today), -1);
  const nowFrom = addDays(end, -27);
  const beforeFrom = addDays(nowFrom, -28);
  const first = sales.reduce<string | null>((m, s) => (m === null || s.date < m ? s.date : m), null);
  if (first === null || mondayOf(first) > beforeFrom) return null;
  const inside = (from: string, to: string) => sales.filter((s) => s.date >= from && s.date <= to);
  const before = inside(beforeFrom, addDays(nowFrom, -1));
  const now = inside(nowFrom, end);
  const total = (rows: readonly Sale[]) => rows.reduce((s, r) => s + r.net, 0);
  if (total(before) <= 0) return null;

  type Side = { name: string; quantity: number; net: number };
  const byProduct = (rows: readonly Sale[]) => {
    const map = new Map<string, Side>();
    for (const s of rows)
      for (const l of s.lines) {
        const key = `${l.product}|${l.unit}`;
        const p = map.get(key) ?? { name: l.name, quantity: 0, net: 0 };
        p.quantity += l.quantity;
        p.net += l.net;
        map.set(key, p);
      }
    return map;
  };
  const a = byProduct(before);
  const b = byProduct(now);
  const parts = { quantity: 0, price: 0, started: 0, stopped: 0, notSplit: 0 };
  const products: ChangeRow[] = [];
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key);
    const y = b.get(key);
    products.push({ key, name: (y ?? x)!.name, before: round(x?.net ?? 0), now: round(y?.net ?? 0), change: round((y?.net ?? 0) - (x?.net ?? 0)) });
    if (!x) parts.started += y!.net;
    else if (!y) parts.stopped -= x.net;
    else if (x.quantity > 0 && y.quantity > 0) {
      const oldPrice = x.net / x.quantity;
      parts.quantity += (y.quantity - x.quantity) * oldPrice;
      parts.price += (y.net / y.quantity - oldPrice) * y.quantity;
    } else parts.notSplit += y.net - x.net;
  }
  const change = total(now) - total(before);
  parts.notSplit = change - parts.quantity - parts.price - parts.started - parts.stopped;
  for (const k of Object.keys(parts) as (keyof typeof parts)[]) parts[k] = round(parts[k]);
  parts.notSplit = round(round(change) - parts.quantity - parts.price - parts.started - parts.stopped);

  const customers = new Map<string, ChangeRow>();
  for (const [rows, side] of [[before, "before"], [now, "now"]] as const)
    for (const s of rows) {
      const key = s.customerId ?? s.customer;
      const c = customers.get(key) ?? { key, name: s.customer, before: 0, now: 0, change: 0 };
      c[side] += s.net;
      customers.set(key, c);
    }
  const biggest = (rows: ChangeRow[]) => rows.map((r) => ({ ...r, before: round(r.before), now: round(r.now), change: round(r.now - r.before) })).filter((r) => Math.abs(r.change) >= 0.01).sort((x, y) => Math.abs(y.change) - Math.abs(x.change) || x.name.localeCompare(y.name)).slice(0, 6);
  return {
    before: { from: beforeFrom, to: addDays(nowFrom, -1), net: round(total(before)), invoices: before.length },
    now: { from: nowFrom, to: end, net: round(total(now)), invoices: now.length },
    change: round(change),
    percent: Math.round((change / total(before)) * 1000) / 10,
    parts,
    customers: biggest([...customers.values()]),
    products: biggest(products),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// How much rests on a few customers

export type Dependence = { from: string; to: string; net: number; customers: number; top: { customerId: string | null; name: string; net: number; share: number }[]; topFiveShare: number; /** The number of equal customers that would spread the risk the same way (1 / sum of squared shares). */ likeEqual: number; /** Invoiced with nobody's name on it: in `net`, but it is no customer. */ unmatched: number };

/** Stands for the customer of an invoice that names none. */
export const NO_CUSTOMER = "Customer not matched";

export function dependence(sales: readonly Sale[], today: string, days = 91): Dependence | null {
  const from = addDays(today, 1 - days);
  const rows = sales.filter((s) => s.date >= from && s.date <= today);
  const net = rows.reduce((s, r) => s + r.net, 0);
  if (net <= 0) return null;
  const by = new Map<string, { customerId: string | null; name: string; net: number }>();
  for (const s of rows) {
    if (s.customerId === null && s.customer === NO_CUSTOMER) continue;
    const key = s.customerId ?? s.customer;
    const c = by.get(key) ?? { customerId: s.customerId, name: s.customer, net: 0 };
    c.net += s.net;
    by.set(key, c);
  }
  const all = [...by.values()].sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
  if (all.length === 0) return null;
  const share = (n: number) => Math.round((n / net) * 1000) / 10;
  return {
    from,
    to: today,
    net: round(net),
    unmatched: round(net - all.reduce((s, c) => s + c.net, 0)),
    customers: all.length,
    top: all.slice(0, 5).map((c) => ({ ...c, net: round(c.net), share: share(c.net) })),
    topFiveShare: share(all.slice(0, 5).reduce((s, c) => s + c.net, 0)),
    likeEqual: Math.round((1 / all.reduce((s, c) => s + (c.net / net) ** 2, 0)) * 10) / 10,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// How each customer is doing

export type Standing = "ATTENTION" | "GOOD" | "FEW";
export const STANDING_LABELS: Record<Standing, string> = { ATTENTION: "Needs attention", GOOD: "Steady", FEW: "Too few orders" };
/** Order days needed before a customer's rhythm is judged. */
export const MIN_ORDER_DAYS = 5;

export type CustomerStanding = {
  customerId: string;
  name: string;
  orders: number;
  lastOrder: string;
  daysSince: number;
  usualGap: number | null;
  overdue: boolean;
  /** Share of the ordered value we could not supply, on orders already compared with their invoice. */
  missingPercent: number | null;
  comparedOrders: number;
  claims: number;
  invoices: number;
  /** Invoiced in the last 8 complete weeks against the 8 before; null when the earlier 8 are not covered or empty. */
  recent: number;
  earlier: number | null;
  changePercent: number | null;
  standing: Standing;
  reasons: string[];
};

export type StandingRules = { missingPercent: number; claimsMin: number; claimsPercent: number; dropPercent: number };
export const STANDING_RULES: StandingRules = { missingPercent: 15, claimsMin: 3, claimsPercent: 20, dropPercent: 40 };

export function customerStandings(demand: readonly Demand[], sales: readonly Sale[], claims: ReadonlyMap<string, number>, today: string, rules: StandingRules = STANDING_RULES): CustomerStanding[] {
  const end = addDays(mondayOf(today), -1);
  const recentFrom = addDays(end, -55);
  const earlierFrom = addDays(recentFrom, -56);
  const firstSale = sales.reduce<string | null>((m, s) => (m === null || s.date < m ? s.date : m), null);
  const covered = firstSale !== null && mondayOf(firstSale) <= earlierFrom;

  const byCustomer = new Map<string, Demand[]>();
  for (const d of demand) if (d.date <= today) byCustomer.set(d.customerId, [...(byCustomer.get(d.customerId) ?? []), d]);
  const salesOf = new Map<string, Sale[]>();
  for (const s of sales) if (s.customerId) salesOf.set(s.customerId, [...(salesOf.get(s.customerId) ?? []), s]);

  const out: CustomerStanding[] = [];
  for (const [customerId, orders] of byCustomer) {
    const days = [...new Set(orders.map((o) => o.date))].sort();
    const gaps = days.slice(1).map((d, i) => daysBetween(days[i]!, d));
    const lastOrder = days.at(-1)!;
    const daysSince = daysBetween(lastOrder, today);
    const enough = days.length >= MIN_ORDER_DAYS;
    const usualGap = enough ? median(gaps) : null;
    // Late only when longer than twice the usual gap AND longer than nearly every gap this customer has had.
    const overdue = usualGap !== null && daysSince > Math.max(2 * usualGap, missWithin(gaps, 0.9));

    const compared = orders.filter((o) => o.compared);
    const priced = compared.flatMap((o) => o.lines).filter((l) => l.value !== null && l.missingValue !== null);
    const orderedValue = priced.reduce((s, l) => s + l.value!, 0);
    const missingPercent = compared.length >= 3 && orderedValue > 0 ? Math.min(100, Math.round((priced.reduce((s, l) => s + l.missingValue!, 0) / orderedValue) * 1000) / 10) : null;

    const own = salesOf.get(customerId) ?? [];
    const sum = (from: string, to: string) => round(own.filter((s) => s.date >= from && s.date <= to).reduce((t, s) => t + s.net, 0));
    const recent = sum(recentFrom, end);
    const before = covered ? sum(earlierFrom, addDays(recentFrom, -1)) : 0;
    const earlier = covered && before > 0 ? before : null;
    const changePercent = earlier === null ? null : Math.round(((recent - earlier) / earlier) * 100);
    const claimCount = claims.get(customerId) ?? 0;

    const reasons: string[] = [];
    if (overdue) reasons.push(`No order for ${daysSince} days; usually every ${usualGap === 1 ? "day" : `${usualGap} days`}`);
    if (missingPercent !== null && missingPercent >= rules.missingPercent) reasons.push(`We could not supply ${missingPercent}% of what they ordered`);
    if (claimCount >= rules.claimsMin && own.length > 0 && (claimCount / own.length) * 100 >= rules.claimsPercent) reasons.push(`${claimCount} claims on ${own.length} invoices`);
    if (enough && changePercent !== null && changePercent <= -rules.dropPercent) reasons.push(`Invoiced sales down ${-changePercent}% on the 8 weeks before`);
    out.push({
      customerId, name: orders[0]!.customer, orders: orders.length, lastOrder, daysSince, usualGap, overdue, missingPercent, comparedOrders: compared.length, claims: claimCount, invoices: own.length, recent, earlier, changePercent,
      standing: reasons.length > 0 ? "ATTENTION" : enough ? "GOOD" : "FEW",
      reasons,
    });
  }
  const rank: Record<Standing, number> = { ATTENTION: 0, GOOD: 1, FEW: 2 };
  return out.sort((a, b) => rank[a.standing] - rank[b.standing] || Math.max(b.recent, b.earlier ?? 0) - Math.max(a.recent, a.earlier ?? 0) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------------------------------------------
// What customers will probably order next week, and how much of it we usually cannot supply

export type ProductOutlook = {
  key: string;
  name: string;
  unit: string;
  forecast: Forecast;
  lastWeek: number;
  /** Share usually not available, on compared orders of the last 8 weeks; null below 3 such orders. */
  missingRate: number | null;
  comparedOrders: number;
  expectedMissing: number | null;
  /** Average order price of the lines priced in the chosen currency; null when none is. */
  price: number | null;
  missingValue: number | null;
};

export function productOutlook(demand: readonly Demand[], today: string, notBefore: string, limit = 40): ProductOutlook[] {
  const current = mondayOf(today);
  const rows = new Map<string, { key: string; name: string; unit: string; history: { date: string; amount: number }[] }>();
  const since = addDays(today, -55);
  const supply = new Map<string, { asked: number; missing: number; orders: Set<string>; value: number; pricedQuantity: number }>();
  for (const d of demand)
    for (const l of d.lines) {
      const key = `${l.product}|${l.unit}`;
      const row = rows.get(key) ?? { key, name: l.name, unit: l.unit, history: [] };
      row.history.push({ date: d.date, amount: l.quantity });
      rows.set(key, row);
      if (d.date < since || d.date > today) continue;
      const s = supply.get(key) ?? { asked: 0, missing: 0, orders: new Set<string>(), value: 0, pricedQuantity: 0 };
      if (d.compared) {
        s.asked += l.quantity;
        s.missing += Math.min(l.missing, l.quantity);
        s.orders.add(d.id);
      }
      if (l.value !== null) {
        s.value += l.value;
        s.pricedQuantity += l.quantity;
      }
      supply.set(key, s);
    }
  const out: ProductOutlook[] = [];
  for (const row of rows.values()) {
    // Not ordered in the last 4 complete weeks or this one: nothing to buy for.
    if (!row.history.some((h) => h.date >= addDays(current, -28) && h.date <= today)) continue;
    const weeks = weeklyTotals(row.history, today, notBefore);
    const forecast = forecastWeeks(weeks.map((w) => w.amount));
    const s = supply.get(row.key);
    const missingRate = s && s.orders.size >= 3 && s.asked > 0 ? s.missing / s.asked : null;
    const price = s && s.pricedQuantity > 0 ? s.value / s.pricedQuantity : null;
    const expectedMissing = forecast.ok && missingRate !== null ? round(forecast.points[NEXT_WEEK]!.expected * missingRate) : null;
    out.push({ key: row.key, name: row.name, unit: row.unit, forecast, lastWeek: weeks.at(-1)?.amount ?? 0, missingRate, comparedOrders: s?.orders.size ?? 0, expectedMissing, price: price === null ? null : round(price), missingValue: expectedMissing !== null && price !== null ? round(expectedMissing * price) : null });
  }
  const worth = (p: ProductOutlook) => (p.forecast.ok ? p.forecast.points[NEXT_WEEK]!.expected : p.lastWeek) * (p.price ?? 0);
  return out.sort((a, b) => Number(b.forecast.ok) - Number(a.forecast.ok) || (b.missingValue ?? 0) - (a.missingValue ?? 0) || worth(b) - worth(a) || a.name.localeCompare(b.name)).slice(0, limit);
}

// ---------------------------------------------------------------------------------------------------------------
// Invoice prices that do not look like the product's usual price

export type OddPrice = { saleId: string; invoice: string; date: string; customer: string; product: string; unit: string; price: number; usual: number; lines: number; percent: number; effect: number };

/** Lines of the last 14 days against the same product and unit in the 12 weeks before them. */
export function oddPrices(sales: readonly Sale[], today: string): OddPrice[] {
  const recentFrom = addDays(today, -13);
  const baseFrom = addDays(recentFrom, -84);
  const usual = new Map<string, number[]>();
  for (const s of sales)
    if (s.date >= baseFrom && s.date < recentFrom)
      for (const l of s.lines) if (l.quantity > 0 && l.net > 0) usual.set(`${l.product}|${l.unit}`, [...(usual.get(`${l.product}|${l.unit}`) ?? []), l.net / l.quantity]);
  const out: OddPrice[] = [];
  for (const s of sales)
    if (s.date >= recentFrom && s.date <= today)
      for (const l of s.lines) {
        const past = usual.get(`${l.product}|${l.unit}`) ?? [];
        if (past.length < 8 || l.quantity <= 0) continue;
        const middle = median(past)!;
        const spread = 1.4826 * median(past.map((p) => Math.abs(p - middle)))!;
        const price = l.net / l.quantity;
        // Outside 3.5 times the usual spread, and at least 25% away, so ordinary price moves are left alone.
        if (Math.abs(price - middle) <= Math.max(3.5 * spread, 0.25 * middle)) continue;
        out.push({ saleId: s.id, invoice: s.number, date: s.date, customer: s.customer, product: l.name, unit: l.unit, price: round(price), usual: round(middle), lines: past.length, percent: Math.round(((price - middle) / middle) * 100), effect: round((price - middle) * l.quantity) });
      }
  return out.sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect) || a.invoice.localeCompare(b.invoice)).slice(0, 15);
}
