import { Prisma } from "@prisma/client";
import { bucketKeyForDate, bucketLabelForKey, type LostSalesAnalyticsPeriod } from "@/lib/lost-sales/analytics-validation";
import type { SalesOverTime, SalesPoint } from "@/lib/reporting/sales-over-time";

/**
 * Milestone 94 -- ordered against invoiced, by the order date, with one reason for every dollar in between. Pure.
 *
 *   ordered - waiting - not supplied - short for another reason + extra quantity +/- price +/- other unit + no order price
 *   = invoiced for what was ordered
 *
 * "Not supplied" is the recorded lost sale, so it equals the Lost sales page; "invoiced" counts only invoice lines linked
 * to an order line, as on the Director's page. An invoice line that is not linked is listed beside it, never added in.
 * An order waits until it is compared with its invoice: before that nobody knows what was short.
 */
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
type Dec = Prisma.Decimal;
const ZERO = D(0);
const money = (v: Dec) => Number(v.toFixed(2));

export const REASONS = ["waiting", "lost", "short", "extra", "price", "unit", "noPrice"] as const;
export type Reason = (typeof REASONS)[number];
export const REASON_NAMES: Record<Reason, string> = {
  waiting: "Waiting for its invoice",
  lost: "Not supplied",
  short: "Short for another reason",
  extra: "More than ordered",
  price: "Another price",
  unit: "Another unit",
  noPrice: "No price on the order",
};

export type ReportLine = {
  orderId: string; reference: string; po: string | null; day: string; customerId: string; customer: string; compared: boolean; invoices: string[];
  productId: string | null; product: string; unit: string;
  ordered: string; price: string | null; invoiced: string; invoicedValue: string; sameUnit: boolean;
  /** The recorded lost sale of this line, in money; "0" when there is none. */
  lost: string;
  /** What staff wrote about the difference. */
  note: string | null;
  /** Named on the order as its salesperson; not who typed it in. */
  salesperson?: { id: string; name: string } | null;
};
/** An invoice line of the order's invoice that is linked to none of its lines. */
export type UnlinkedLine = { orderId: string; reference: string; customerId: string; customer: string; invoice: string; product: string; unit: string; quantity: string; value: string };

export type Parts = Partial<Record<Reason, number>>;
export type Group = { key: string; label: string; orders: number; ordered: number; waiting: number; /** Everything but waiting. */ difference: number; invoiced: number; /** Not supplied, positive. */ lost: number; /** Of what was ordered on compared orders, by value. */ supplied: number | null; parts: Parts };
export type ProductGroup = Group & { unit: string; orderedQuantity: number; /** Null when an invoice used another unit. */ invoicedQuantity: number | null };
export type OrderGroup = Group & { salespersonKey: string; customer: string; customerId: string; po: string | null; day: string; invoices: string[]; compared: boolean; differing: number };
export type LineResult = {
  key: string; orderId: string; reference: string; customerId: string; customer: string; day: string; productKey: string; product: string; unit: string; invoices: string[];
  ordered: number; invoiced: number; orderPrice: number | null; invoicePrice: number | null; orderValue: number | null; invoiceValue: number; difference: number;
  reasons: Reason[]; parts: Parts; note: string | null;
};
export type OrderReport = {
  totals: Group & { lines: number; compared: number; waitingOrders: number };
  products: ProductGroup[]; customers: Group[]; /** For managers only. */ salespeople: Group[]; orders: OrderGroup[]; /** Only lines that differ. */ lines: LineResult[];
  unlinked: UnlinkedLine[]; unlinkedValue: number;
  sales: SalesOverTime; /** How the days are grouped in `sales`. */ period: LostSalesAnalyticsPeriod;
};

export const NOBODY = "none";
export const productKeyOf = (l: Pick<ReportLine, "productId" | "product" | "unit">) => `${l.productId ?? l.product.trim().toUpperCase()}|${l.unit.trim().toUpperCase()}`;

type LineParts = { orderValue: Dec; invoiced: Dec; parts: Map<Reason, Dec>; notable: Reason[] };

/** Every dollar between the two values of one line, by reason. `waits` is decided per order. */
function partsOf(l: ReportLine, waits: boolean): LineParts {
  const ordered = D(l.ordered), invoiced = D(l.invoiced), value = D(l.invoicedValue), lost = l.compared ? D(l.lost) : ZERO;
  const price = l.price === null ? null : D(l.price);
  const orderValue = price === null ? ZERO : ordered.times(price);
  const parts = new Map<Reason, Dec>();
  const notable: Reason[] = [];
  const add = (r: Reason, amount: Dec, notice = !amount.isZero()) => { if (!amount.isZero()) parts.set(r, amount); if (notice) notable.push(r); };
  if (waits) add("waiting", value.minus(orderValue), true);
  else {
    add("lost", lost.negated());
    if (price === null) add("noPrice", value.plus(lost), !value.isZero());
    else if (!l.sameUnit) add("unit", value.minus(orderValue).plus(lost), true);
    else {
      const short = Prisma.Decimal.max(ordered.minus(invoiced), 0).times(price).minus(lost);
      add("short", short.negated(), short.abs().greaterThanOrEqualTo("0.01"));
      add("extra", Prisma.Decimal.max(invoiced.minus(ordered), 0).times(price));
      const other = value.minus(invoiced.times(price));
      // SAP rounds a unit price to the cent, so up to half a cent a unit is not another price. It still adds up here.
      add("price", other, other.abs().greaterThan(Prisma.Decimal.max(invoiced.times("0.005"), "0.01")));
    }
  }
  return { orderValue, invoiced: value, parts, notable };
}

type Sum = { label: string; orders: Set<string>; ordered: Dec; invoiced: Dec; parts: Map<Reason, Dec>; asked: Dec; lost: Dec };
const empty = (label: string): Sum => ({ label, orders: new Set(), ordered: ZERO, invoiced: ZERO, parts: new Map(), asked: ZERO, lost: ZERO });
function put(s: Sum, l: ReportLine, p: LineParts) {
  s.orders.add(l.orderId);
  s.ordered = s.ordered.plus(p.orderValue);
  s.invoiced = s.invoiced.plus(p.invoiced);
  for (const [k, v] of p.parts) s.parts.set(k, (s.parts.get(k) ?? ZERO).plus(v));
  if (l.compared) { s.asked = s.asked.plus(p.orderValue); s.lost = s.lost.plus(l.lost); }
}
/** The same rounding as the Supplied figure of the Lost sales page. */
const suppliedOf = (s: Sum) => (s.asked.isZero() ? null : Math.round((100 - Math.min(100, Math.round(Number(s.lost.dividedBy(s.asked).times(1000))) / 10)) * 10) / 10);
function groupOf(key: string, s: Sum): Group {
  const waiting = s.parts.get("waiting") ?? ZERO;
  return {
    key, label: s.label, orders: s.orders.size, ordered: money(s.ordered), invoiced: money(s.invoiced), waiting: money(waiting), difference: money(s.invoiced.minus(s.ordered).minus(waiting)), lost: money(s.lost), supplied: suppliedOf(s),
    parts: Object.fromEntries(REASONS.flatMap((r) => { const v = s.parts.get(r); return v && !v.isZero() ? [[r, money(v)]] : []; })),
  };
}

export function buildOrderReport(lines: readonly ReportLine[], unlinked: readonly UnlinkedLine[], f: { from: string; to: string; currency: string }): OrderReport {
  const byOrder = new Map<string, ReportLine[]>();
  for (const l of lines) byOrder.set(l.orderId, [...(byOrder.get(l.orderId) ?? []), l]);
  const days = (Date.parse(f.to) - Date.parse(f.from)) / 86_400_000 + 1;
  const period: LostSalesAnalyticsPeriod = days <= 45 ? "day" : days <= 200 ? "week" : "month";

  const total = empty("");
  const customers = new Map<string, Sum>(), people = new Map<string, Sum>(), products = new Map<string, Sum>(), orders = new Map<string, Sum>(), buckets = new Map<string, Sum>();
  const quantity = new Map<string, { unit: string; ordered: Dec; invoiced: Dec; same: boolean }>();
  const results: LineResult[] = [];
  const differing = new Map<string, number>();
  let unpriced = 0;
  const at = (map: Map<string, Sum>, key: string, label: string) => { let s = map.get(key); if (!s) map.set(key, (s = empty(label))); return s; };

  for (const own of byOrder.values()) {
    const value = own.reduce((s, l) => s.plus(l.price === null ? 0 : D(l.ordered).times(l.price)), ZERO);
    const invoicedSoFar = own.reduce((s, l) => s.plus(l.invoicedValue), ZERO);
    const waits = !own[0]!.compared && value.greaterThan(invoicedSoFar);
    own.forEach((l, i) => {
      const p = partsOf(l, waits);
      const pk = productKeyOf(l);
      put(total, l, p);
      put(at(customers, l.customerId, l.customer), l, p);
      put(at(people, l.salesperson?.id ?? NOBODY, l.salesperson?.name ?? "No salesperson on the order"), l, p);
      put(at(products, pk, l.product), l, p);
      put(at(orders, l.orderId, l.reference), l, p);
      put(at(buckets, bucketKeyForDate(new Date(`${l.day}T00:00:00Z`), period), ""), l, p);
      if (l.price === null) unpriced += 1;
      const q = quantity.get(pk) ?? { unit: l.unit.trim().toUpperCase(), ordered: ZERO, invoiced: ZERO, same: true };
      quantity.set(pk, { ...q, ordered: q.ordered.plus(l.ordered), invoiced: q.invoiced.plus(l.invoiced), same: q.same && l.sameUnit });
      if (p.notable.length === 0) return;
      if (!waits) differing.set(l.orderId, (differing.get(l.orderId) ?? 0) + 1);
      results.push({
        key: `${l.orderId}|${i}`, orderId: l.orderId, reference: l.reference, customerId: l.customerId, customer: l.customer, day: l.day, productKey: pk, product: l.product, unit: l.unit, invoices: l.invoices,
        ordered: Number(l.ordered), invoiced: Number(l.invoiced), orderPrice: l.price === null ? null : Number(l.price), invoicePrice: D(l.invoiced).isZero() ? null : Number(D(l.invoicedValue).dividedBy(l.invoiced).toFixed(4)),
        orderValue: l.price === null ? null : money(p.orderValue), invoiceValue: money(p.invoiced), difference: money(p.invoiced.minus(p.orderValue)),
        reasons: p.notable, parts: Object.fromEntries(p.notable.map((r) => [r, money(p.parts.get(r) ?? ZERO)])), note: l.note,
      });
    });
  }

  const points: SalesPoint[] = [];
  const seen = new Set<string>();
  for (let day = Date.parse(`${f.from}T00:00:00Z`), n = 0; day <= Date.parse(`${f.to}T00:00:00Z`) && n < 800; day += 86_400_000, n++) {
    const bucket = bucketKeyForDate(new Date(day), period);
    if (seen.has(bucket)) continue;
    seen.add(bucket);
    points.push(pointOf(bucket, bucketLabelForKey(bucket, period), buckets.get(bucket) ?? empty("")));
  }
  const biggest = <T extends Group>(rows: T[]) => rows.sort((a, b) => a.difference - b.difference || b.ordered - a.ordered || a.label.localeCompare(b.label));
  const { bucket: _b, label: _l, ...totals } = pointOf("", "", total);
  void _b; void _l;
  return {
    totals: { ...groupOf("total", total), lines: lines.length, compared: [...byOrder.values()].filter((o) => o[0]!.compared).length, waitingOrders: [...byOrder.values()].filter((o) => !o[0]!.compared).length },
    customers: biggest([...customers].map(([k, s]) => groupOf(k, s))),
    salespeople: [...people].map(([k, s]) => groupOf(k, s)).sort((a, b) => b.ordered - a.ordered || a.label.localeCompare(b.label)),
    products: biggest([...products].map(([k, s]): ProductGroup => { const q = quantity.get(k)!; return { ...groupOf(k, s), unit: q.unit, orderedQuantity: Number(q.ordered), invoicedQuantity: q.same ? Number(q.invoiced) : null }; })),
    orders: biggest([...orders].map(([k, s]): OrderGroup => { const l = byOrder.get(k)![0]!; return { ...groupOf(k, s), salespersonKey: l.salesperson?.id ?? NOBODY, customer: l.customer, customerId: l.customerId, po: l.po, day: l.day, invoices: l.invoices, compared: l.compared, differing: differing.get(k) ?? 0 }; })),
    lines: results.sort((a, b) => a.difference - b.difference || a.product.localeCompare(b.product)),
    unlinked: [...unlinked].sort((a, b) => Number(b.value) - Number(a.value)),
    unlinkedValue: money(unlinked.reduce((s, u) => s.plus(u.value), ZERO)),
    sales: { currency: f.currency, points, totals, unpriced, unproven: 0, splitsLost: true },
    period,
  };
}

function pointOf(bucket: string, label: string, s: Sum): SalesPoint {
  const waiting = (s.parts.get("waiting") ?? ZERO).negated();
  return { bucket, label, orders: s.orders.size, ordered: money(s.ordered), invoiced: money(s.invoiced), waiting: money(waiting), lost: money(s.lost), other: money(s.ordered.minus(s.invoiced).minus(waiting).minus(s.lost)) };
}

export type Tab = "overview" | "products" | "customers" | "salespeople" | "orders" | "lines" | "invoices";
export type Finding = { key: string; title: string; detail: string; action: string; href: string; amount: number };
const n = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** What to correct or decide, the most money first; nothing under a dollar. The amounts are different matters, not a sum. */
export function reportFindings(r: OrderReport, link: (tab: Tab, extra?: Record<string, string>) => string, lostHref: string): Finding[] {
  const of = (reason: Reason, test: (v: number) => boolean = () => true) => { const rows = r.lines.filter((l) => l.reasons.includes(reason) && test(l.parts[reason] ?? 0)); return { rows, amount: money(rows.reduce((s, l) => s.plus(l.parts[reason] ?? 0), ZERO).abs()) }; };
  const worst = (rows: LineResult[], reason: Reason) => [...rows].sort((a, b) => Math.abs(b.parts[reason] ?? 0) - Math.abs(a.parts[reason] ?? 0))[0]!;
  const out: Finding[] = [];
  const low = of("price", (v) => v < 0), high = of("price", (v) => v > 0);
  if (low.rows.length) out.push({ key: "low", title: `${n(low.rows.length, "line")} invoiced below the order price`, detail: `Most on ${worst(low.rows, "price").product}, ${worst(low.rows, "price").customer}.`, action: "Agree the right price and correct SAP or the price list.", href: link("lines", { reason: "price" }), amount: low.amount });
  if (high.rows.length) out.push({ key: "high", title: `${n(high.rows.length, "line")} invoiced above the order price`, detail: `Most on ${worst(high.rows, "price").product}, ${worst(high.rows, "price").customer}. The customer may claim it back.`, action: "Check before the customer does.", href: link("lines", { reason: "price" }), amount: high.amount });
  const lost = of("lost");
  if (lost.rows.length) out.push({ key: "lost", title: `${n(lost.rows.length, "line")} not supplied in full`, detail: `Most on ${worst(lost.rows, "lost").product}. An estimate at order prices.`, action: "See which products to buy more of.", href: lostHref, amount: r.totals.lost });
  const short = of("short", (v) => v < 0);
  if (short.rows.length) out.push({ key: "short", title: `${n(short.rows.length, "line")} short but not counted as lost sales`, detail: "The customer asked for less, another invoice is still to come, or it was left off by mistake.", action: "Read the reasons and correct the wrong ones.", href: link("lines", { reason: "short" }), amount: short.amount });
  const extra = of("extra");
  if (extra.rows.length) out.push({ key: "extra", title: `${n(extra.rows.length, "line")} invoiced for more than was ordered`, detail: `Most on ${worst(extra.rows, "extra").product}, ${worst(extra.rows, "extra").customer}.`, action: "Check that the customer agreed.", href: link("lines", { reason: "extra" }), amount: extra.amount });
  const unit = of("unit");
  if (unit.rows.length) out.push({ key: "unit", title: `${n(unit.rows.length, "line")} invoiced in another unit`, detail: "The quantities cannot be compared.", action: "Set the pack size of the product.", href: link("lines", { reason: "unit" }), amount: unit.amount });
  const noPrice = of("noPrice");
  if (noPrice.rows.length) out.push({ key: "noPrice", title: `${n(noPrice.rows.length, "line")} invoiced without a price on the order`, detail: "Nobody can tell whether the invoice is right.", action: "Enter the price on the order.", href: link("lines", { reason: "noPrice" }), amount: noPrice.amount });
  if (r.unlinked.length) out.push({ key: "unlinked", title: `${n(r.unlinked.length, "invoice line")} for a product not on the order`, detail: `Most on ${r.unlinked[0]!.product}, invoice ${r.unlinked[0]!.invoice}. Not in the figures above.`, action: "Link the line to the order, or add the product.", href: link("lines", { reason: "unlinked" }), amount: r.unlinkedValue });
  const here = r.orders.filter((o) => !o.compared && o.invoices.length > 0);
  if (here.length) out.push({ key: "here", title: `${n(here.length, "order")} with an invoice but not compared`, detail: `Oldest: ${[...here].sort((a, b) => a.day.localeCompare(b.day))[0]!.customer}.`, action: "Compare them.", href: "/invoicing", amount: money(here.reduce((s, o) => s.plus(o.ordered), ZERO)) });
  return out.filter((x) => x.amount >= 1).sort((a, b) => b.amount - a.amount);
}
