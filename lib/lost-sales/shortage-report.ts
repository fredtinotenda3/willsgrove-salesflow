import { bucketKeyForDate, bucketLabelForKey, type LostSalesAnalyticsPeriod } from "@/lib/lost-sales/analytics-validation";

/**
 * Milestone 90 -- what customers asked for and did not get, in money. Pure.
 *
 * Every figure comes from the same list: the lines of orders already compared with their SAP invoice, short or not. So
 * "35% not supplied" is 35% of everything asked for, and the products, customers and dates always add up to the total.
 * One currency at a time. Money only: kilograms and packets are never added; quantities appear per product and unit.
 */
export type ShortageLine = {
  orderId: string;
  reference: string;
  /** The order date, YYYY-MM-DD. */
  day: string;
  customerId: string;
  customer: string;
  productId: string | null;
  sapItemCode: string | null;
  product: string;
  unit: string;
  ordered: number;
  /** Selling price on the order line; null when it has none. */
  price: number | null;
  short: number;
  /** Price the shortage was recorded at; the line's own price when it had none. */
  shortPrice: number | null;
};

export type ShortageTotals = {
  asked: number;
  lost: number;
  /** Lost as a share of what was asked for, 0-100; null when nothing priced was asked for. */
  lostPercent: number | null;
  orders: number;
  ordersShort: number;
  customers: number;
  customersShort: number;
  /** Lost on lines where nothing at all was supplied; the rest of `lost` was partly supplied. */
  nothingSupplied: number;
  /** Short lines with no price: their loss is not in `lost`. */
  unpriced: number;
};
export type ShortagePoint = { bucket: string; label: string; asked: number; supplied: number; lost: number; lostPercent: number | null; orders: number };
export type ShortProduct = { key: string; productId: string | null; product: string; unit: string; sapItemCode: string | null; ordered: number; short: number; asked: number; lost: number; share: number; running: number; orders: number; ordersShort: number };
export type ShortCustomer = { customerId: string; customer: string; asked: number; lost: number; lostPercent: number | null; orders: number; ordersShort: number };
export type ShortageHeat = { columns: { bucket: string; label: string }[]; rows: { key: string; product: string; unit: string; cells: { lost: number; ordered: boolean }[] }[]; max: number };
export type ShortLine = Omit<ShortageLine, "price" | "shortPrice"> & { lost: number | null };

export type ShortageReport = {
  totals: ShortageTotals;
  before: ShortageTotals;
  points: ShortagePoint[];
  products: ShortProduct[];
  customers: ShortCustomer[];
  heat: ShortageHeat | null;
  lines: ShortLine[];
};

const round = (n: number) => Math.round(n * 100) / 100;
const tidyQty = (n: number) => Math.round(n * 10_000) / 10_000;
const percent = (part: number, whole: number) => (whole > 0 ? Math.min(100, Math.round((part / whole) * 1000) / 10) : null);
const askedOf = (l: ShortageLine) => (l.price === null ? 0 : l.ordered * l.price);
const lostOf = (l: ShortageLine) => (l.short > 0 ? l.short * (l.shortPrice ?? l.price ?? 0) : 0);
const isUnpriced = (l: ShortageLine) => l.short > 0 && (l.shortPrice ?? l.price ?? 0) <= 0;
const date = (day: string) => new Date(`${day}T00:00:00Z`);
export const productKey = (l: Pick<ShortageLine, "sapItemCode" | "productId" | "product" | "unit">) => `${l.sapItemCode?.trim().toUpperCase() || l.productId || l.product.trim().toLowerCase()}|${l.unit.toUpperCase()}`;

export function shortageTotals(lines: readonly ShortageLine[]): ShortageTotals {
  const asked = lines.reduce((s, l) => s + askedOf(l), 0);
  const lost = lines.reduce((s, l) => s + lostOf(l), 0);
  const short = lines.filter((l) => l.short > 0);
  const count = (from: readonly ShortageLine[], of: (l: ShortageLine) => string) => new Set(from.map(of)).size;
  return {
    asked: round(asked),
    lost: round(lost),
    lostPercent: percent(lost, asked),
    orders: count(lines, (l) => l.orderId),
    ordersShort: count(short, (l) => l.orderId),
    customers: count(lines, (l) => l.customerId),
    customersShort: count(short, (l) => l.customerId),
    nothingSupplied: round(short.filter((l) => l.short >= l.ordered).reduce((s, l) => s + lostOf(l), 0)),
    unpriced: short.filter(isUnpriced).length,
  };
}

/** Every period between the dates, the empty ones too: a day with no orders is not a day with no losses. */
function pointsOf(lines: readonly ShortageLine[], from: string, to: string, period: LostSalesAnalyticsPeriod): ShortagePoint[] {
  const map = new Map<string, { asked: number; lost: number; orders: Set<string> }>();
  for (let d = date(from), n = 0; d <= date(to) && n < 800; d = new Date(d.getTime() + 86_400_000), n++) {
    const bucket = bucketKeyForDate(d, period);
    if (!map.has(bucket)) map.set(bucket, { asked: 0, lost: 0, orders: new Set() });
  }
  for (const l of lines) {
    const p = map.get(bucketKeyForDate(date(l.day), period));
    if (!p) continue;
    p.asked += askedOf(l);
    p.lost += lostOf(l);
    p.orders.add(l.orderId);
  }
  return [...map].map(([bucket, p]) => ({
    bucket, label: bucketLabelForKey(bucket, period),
    asked: round(p.asked), lost: round(p.lost), supplied: round(Math.max(0, p.asked - p.lost)), lostPercent: percent(p.lost, p.asked), orders: p.orders.size,
  }));
}

function productsOf(lines: readonly ShortageLine[]): ShortProduct[] {
  const map = new Map<string, { first: ShortageLine; ordered: number; short: number; asked: number; lost: number; orders: Set<string>; ordersShort: Set<string> }>();
  for (const l of lines) {
    const key = productKey(l);
    const p = map.get(key) ?? { first: l, ordered: 0, short: 0, asked: 0, lost: 0, orders: new Set<string>(), ordersShort: new Set<string>() };
    p.ordered += l.ordered;
    p.short += l.short;
    p.asked += askedOf(l);
    p.lost += lostOf(l);
    p.orders.add(l.orderId);
    if (l.short > 0) p.ordersShort.add(l.orderId);
    map.set(key, p);
  }
  const total = [...map.values()].reduce((s, p) => s + p.lost, 0);
  let running = 0;
  return [...map]
    .filter(([, p]) => p.short > 0)
    .sort(([, a], [, b]) => b.lost - a.lost || b.ordersShort.size - a.ordersShort.size || a.first.product.localeCompare(b.first.product))
    .map(([key, p]) => {
      running += p.lost;
      return {
        key, productId: p.first.productId, product: p.first.product, unit: p.first.unit, sapItemCode: p.first.sapItemCode,
        ordered: tidyQty(p.ordered), short: tidyQty(p.short), asked: round(p.asked), lost: round(p.lost),
        share: percent(p.lost, total) ?? 0, running: percent(running, total) ?? 0, orders: p.orders.size, ordersShort: p.ordersShort.size,
      };
    });
}

function customersOf(lines: readonly ShortageLine[]): ShortCustomer[] {
  const map = new Map<string, ShortageLine[]>();
  for (const l of lines) map.set(l.customerId, [...(map.get(l.customerId) ?? []), l]);
  return [...map.values()]
    .map((own) => {
      const t = shortageTotals(own);
      return { customerId: own[0]!.customerId, customer: own[0]!.customer, asked: t.asked, lost: t.lost, lostPercent: t.lostPercent, orders: t.orders, ordersShort: t.ordersShort };
    })
    .filter((c) => c.ordersShort > 0)
    .sort((a, b) => b.lost - a.lost || a.customer.localeCompare(b.customer));
}

const HEAT_PRODUCTS = 12;
const HEAT_COLUMNS = 16;

/** The costliest products against time, to tell a shortage that repeats from one bad day. Null when there is too little time to compare. */
function heatOf(lines: readonly ShortageLine[], products: readonly ShortProduct[]): ShortageHeat | null {
  const days = [...new Set(lines.map((l) => l.day))];
  const keysFor = (period: LostSalesAnalyticsPeriod) => [...new Set(days.map((d) => bucketKeyForDate(date(d), period)))].sort();
  const period = (["day", "week", "month"] as const).find((p) => keysFor(p).length <= HEAT_COLUMNS) ?? "month";
  const keys = keysFor(period).slice(-HEAT_COLUMNS);
  const top = products.filter((p) => p.lost > 0).slice(0, HEAT_PRODUCTS);
  if (keys.length < 3 || top.length === 0) return null;
  const cell = new Map<string, number>();
  for (const l of lines) {
    const k = `${productKey(l)}#${bucketKeyForDate(date(l.day), period)}`;
    cell.set(k, (cell.get(k) ?? 0) + lostOf(l));
  }
  const rows = top.map((p) => ({ key: p.key, product: p.product, unit: p.unit, cells: keys.map((b) => ({ lost: round(cell.get(`${p.key}#${b}`) ?? 0), ordered: cell.has(`${p.key}#${b}`) })) }));
  return { columns: keys.map((bucket) => ({ bucket, label: bucketLabelForKey(bucket, period) })), rows, max: Math.max(...rows.flatMap((r) => r.cells.map((c) => c.lost))) };
}

export function buildShortageReport(lines: readonly ShortageLine[], f: { from: string; to: string; period: LostSalesAnalyticsPeriod }): ShortageReport {
  const now = lines.filter((l) => l.day >= f.from && l.day <= f.to);
  const products = productsOf(now);
  return {
    totals: shortageTotals(now),
    before: shortageTotals(lines.filter((l) => l.day < f.from)),
    points: pointsOf(now, f.from, f.to, f.period),
    products,
    customers: customersOf(now),
    heat: heatOf(now, products),
    lines: now
      .filter((l) => l.short > 0)
      .map(({ price, shortPrice, ...l }) => ({ ...l, lost: isUnpriced({ price, shortPrice, ...l }) ? null : round(lostOf({ price, shortPrice, ...l })) }))
      .sort((a, b) => (b.lost ?? 0) - (a.lost ?? 0) || a.day.localeCompare(b.day)),
  };
}

/** The other side of "not supplied", so the two always add up to 100. */
export const suppliedPercent = (lostPercent: number | null) => (lostPercent === null ? null : Math.round((100 - lostPercent) * 10) / 10);

/** How many products, costliest first, it takes to reach this share of the loss. */
export const productsForShare = (products: readonly ShortProduct[], share: number) => {
  const at = products.findIndex((p) => p.running >= share);
  return at < 0 ? products.length : at + 1;
};

const list = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
/** A shortage on this many orders is a habit, not an accident. */
export const REPEAT_ORDERS = 3;

/** What the figures say, in order of money. Each sentence is counted from the report; nothing is assumed about why. */
export function shortageFindings(r: ShortageReport, money: (v: number) => string): string[] {
  if (r.totals.lost <= 0) return [];
  const out: string[] = [];
  const half = productsForShare(r.products, 50);
  if (r.products.length > 1) out.push(`${half === 1 ? "One product makes" : `${half} of ${r.products.length} short products make`} half of the loss. Start with ${list(r.products.slice(0, Math.min(3, half)).map((p) => p.product))}.`);
  const none = percent(r.totals.nothingSupplied, r.totals.lost) ?? 0;
  if (none >= 1) out.push(`${Math.round(none)}% of the loss is lines where nothing at all was supplied${none < 99.5 ? "; the rest was supplied in part" : ""}.`);
  const repeat = r.products.filter((p) => p.ordersShort >= REPEAT_ORDERS);
  if (repeat.length > 0 && r.products.length > 1) out.push(`${repeat.length} product${repeat.length === 1 ? " was" : "s were"} short on ${REPEAT_ORDERS} or more orders, worth ${money(round(repeat.reduce((s, p) => s + p.lost, 0)))}.`);
  const worst = r.customers[0];
  if (worst && r.customers.length > 1) out.push(`${worst.customer} went short the most: ${money(worst.lost)}${worst.lostPercent === null ? "" : `, ${worst.lostPercent}% of what it asked for`}.`);
  return out;
}
