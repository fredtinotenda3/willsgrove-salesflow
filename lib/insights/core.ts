import { Prisma } from "@prisma/client";

/**
 * Milestone 59 -- order vs SAP invoice, product by product (pure).
 *
 * Basis: order value = ordered quantity x order price (excl. VAT); invoice value = the net of the SAP invoice lines.
 * The bridge from one to the other closes exactly:
 *   order value - short supply + extra quantity + price changes + additional products (+ other unit / no order price)
 *   = invoice value
 * Quantities in different units are never compared. A difference is never assumed to be a stock shortage.
 */
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);
const min = (a: Prisma.Decimal, b: Prisma.Decimal) => (a.lessThan(b) ? a : b);

export type TripStage = "NO_TRIP" | "ON_TRIP" | "TRIP_SETTLED" | "NO_TRIP_DELIVERED";
export const STAGE_LABELS: Record<TripStage, string> = {
  NO_TRIP: "No trip yet",
  ON_TRIP: "On a trip",
  TRIP_SETTLED: "Trip settled",
  NO_TRIP_DELIVERED: "Delivered without a trip",
};
/** History: nothing more is expected to change on these. */
export const SETTLED_STAGES: ReadonlySet<TripStage> = new Set(["TRIP_SETTLED", "NO_TRIP_DELIVERED"]);

export type InsightLineInput = {
  product: string;
  unit: string;
  ordered: string;
  orderPrice: string | null;
  invoiced: string;
  invoicedValue: string;
  invoiceUnits: string[];
  reason: string | null;
};
export type InsightExtraInput = { product: string; unit: string; quantity: string; value: string };
export type InsightOrderInput = {
  orderId: string;
  reference: string;
  customerName: string;
  customerPoReference: string | null;
  currency: string;
  invoiceDate: string;
  invoiceNumbers: string[];
  compared: boolean;
  stage: TripStage;
  trip: { id: string; reference: string } | null;
  lines: InsightLineInput[];
  extras: InsightExtraInput[];
};

export type RowStatus = "MATCHED" | "SHORT" | "NOT_INVOICED" | "EXCESS" | "PRICE" | "ADDITIONAL" | "UNIT" | "NO_PRICE";
export const ROW_STATUS_LABELS: Record<RowStatus, string> = {
  MATCHED: "Matched",
  SHORT: "Short supplied",
  NOT_INVOICED: "Not invoiced",
  EXCESS: "Excess quantity",
  PRICE: "Price changed",
  ADDITIONAL: "Additional product",
  UNIT: "Other unit: check",
  NO_PRICE: "No order price",
};

export type InsightRow = {
  product: string;
  unit: string;
  ordered: string | null;
  invoiced: string;
  variance: string | null;
  orderPrice: string | null;
  invoicePrice: string | null;
  orderValue: string | null;
  invoiceValue: string;
  status: RowStatus;
  note: string | null;
};

export const BRIDGE_KEYS = ["short", "excess", "price", "additional", "unit", "noPrice"] as const;
export type BridgeKey = (typeof BRIDGE_KEYS)[number];
export const BRIDGE_LABELS: Record<BridgeKey, string> = {
  short: "Short supply",
  excess: "Extra quantity",
  price: "Price changes",
  additional: "Additional products",
  unit: "Invoiced in another unit",
  noPrice: "Lines without an order price",
};
export type BridgeItem = { product: string; unit: string; quantity: string; amount: string };
export type BridgeStep = { key: BridgeKey; label: string; amount: string; items: BridgeItem[] };

export type ProductTotal = { product: string; unit: string; ordered: string; invoiced: string; orderValue: string; invoiceValue: string; difference: string };

export type Summary = {
  orderValue: string;
  invoiceValue: string;
  variance: string;
  variancePercent: string | null;
  /** Share of the order value that was invoiced, at order prices; null with nothing comparable. */
  fulfilmentPercent: string | null;
  lines: number;
  linesSupplied: number;
  exceptions: number;
  bridge: BridgeStep[];
  products: ProductTotal[];
};

export type InsightOrder = Omit<InsightOrderInput, "lines" | "extras"> & { rows: InsightRow[]; orderValue: string; invoiceValue: string; variance: string };
export type Insight = { orders: InsightOrder[]; summary: Summary; trend: { date: string; orderValue: string; invoiceValue: string }[] };

const fixed = (v: Prisma.Decimal) => v.toFixed(2);
const qty = (v: Prisma.Decimal) => v.toDecimalPlaces(4).toString();
const signedQty = (v: Prisma.Decimal) => `${v.greaterThan(0) ? "+" : ""}${qty(v)}`;
const sameUnit = (line: InsightLineInput) => line.invoiceUnits.every((u) => u.trim() === "" || u.trim().toUpperCase() === line.unit.trim().toUpperCase());

type Contribution = { key: BridgeKey; quantity: Prisma.Decimal; amount: Prisma.Decimal };

function lineRow(line: InsightLineInput): { row: InsightRow; parts: Contribution[]; orderValue: Prisma.Decimal; supplied: Prisma.Decimal; comparable: Prisma.Decimal } {
  const ordered = D(line.ordered);
  const invoiced = D(line.invoiced);
  const value = D(line.invoicedValue);
  const price = line.orderPrice === null ? null : D(line.orderPrice);
  const invoicePrice = invoiced.isZero() ? null : value.dividedBy(invoiced);
  const units = sameUnit(line);
  const orderValue = price === null ? null : ordered.times(price);
  const variance = units ? invoiced.minus(ordered) : null;
  const parts: Contribution[] = [];
  let supplied = ZERO;
  let comparable = ZERO;
  let status: RowStatus;
  if (price === null) {
    status = "NO_PRICE";
    parts.push({ key: "noPrice", quantity: invoiced, amount: value });
  } else if (!units) {
    status = "UNIT";
    parts.push({ key: "unit", quantity: invoiced, amount: value.minus(orderValue!) });
  } else {
    const short = Prisma.Decimal.max(ordered.minus(invoiced), 0);
    const excess = Prisma.Decimal.max(invoiced.minus(ordered), 0);
    const priceDiff = value.minus(invoiced.times(price));
    if (!short.isZero()) parts.push({ key: "short", quantity: short.negated(), amount: short.times(price).negated() });
    if (!excess.isZero()) parts.push({ key: "excess", quantity: excess, amount: excess.times(price) });
    if (!priceDiff.isZero()) parts.push({ key: "price", quantity: invoiced, amount: priceDiff });
    supplied = min(ordered, invoiced).times(price);
    comparable = orderValue!;
    // SAP prints a unit price rounded to the cent, so up to half a cent a unit is not a price change.
    const priceChanged = priceDiff.abs().greaterThan(Prisma.Decimal.max(invoiced.times("0.005"), "0.01"));
    status = invoiced.isZero() && !ordered.isZero() ? "NOT_INVOICED" : !short.isZero() ? "SHORT" : !excess.isZero() ? "EXCESS" : priceChanged ? "PRICE" : "MATCHED";
  }
  return {
    row: {
      product: line.product,
      unit: line.unit,
      ordered: qty(ordered),
      invoiced: qty(invoiced),
      variance: variance === null ? null : signedQty(variance),
      orderPrice: price === null ? null : fixed(price),
      invoicePrice: invoicePrice === null ? null : fixed(invoicePrice),
      orderValue: orderValue === null ? null : fixed(orderValue),
      invoiceValue: fixed(value),
      status,
      note: line.reason,
    },
    parts,
    orderValue: orderValue ?? ZERO,
    supplied,
    comparable,
  };
}

export function buildInsight(inputs: readonly InsightOrderInput[]): Insight {
  const bridge = new Map<BridgeKey, { amount: Prisma.Decimal; items: Map<string, { product: string; unit: string; quantity: Prisma.Decimal; amount: Prisma.Decimal }> }>();
  const products = new Map<string, { product: string; unit: string; ordered: Prisma.Decimal; invoiced: Prisma.Decimal; orderValue: Prisma.Decimal; invoiceValue: Prisma.Decimal }>();
  const trend = new Map<string, { orderValue: Prisma.Decimal; invoiceValue: Prisma.Decimal }>();
  let orderTotal = ZERO;
  let invoiceTotal = ZERO;
  let supplied = ZERO;
  let comparable = ZERO;
  let lines = 0;
  let linesSupplied = 0;
  let exceptions = 0;

  const addPart = (product: string, unit: string, p: Contribution) => {
    const step = bridge.get(p.key) ?? { amount: ZERO, items: new Map() };
    const item = step.items.get(`${product}|${unit}`) ?? { product, unit, quantity: ZERO, amount: ZERO };
    step.items.set(`${product}|${unit}`, { product, unit, quantity: item.quantity.plus(p.quantity), amount: item.amount.plus(p.amount) });
    step.amount = step.amount.plus(p.amount);
    bridge.set(p.key, step);
  };
  const addProduct = (product: string, unit: string, ordered: Prisma.Decimal, invoiced: Prisma.Decimal, orderValue: Prisma.Decimal, invoiceValue: Prisma.Decimal) => {
    const k = `${product}|${unit.toUpperCase()}`;
    const x = products.get(k) ?? { product, unit, ordered: ZERO, invoiced: ZERO, orderValue: ZERO, invoiceValue: ZERO };
    products.set(k, { ...x, ordered: x.ordered.plus(ordered), invoiced: x.invoiced.plus(invoiced), orderValue: x.orderValue.plus(orderValue), invoiceValue: x.invoiceValue.plus(invoiceValue) });
  };

  const orders: InsightOrder[] = inputs.map((o) => {
    let ov = ZERO;
    let iv = ZERO;
    const rows: InsightRow[] = [];
    for (const line of o.lines) {
      const r = lineRow(line);
      rows.push(r.row);
      for (const p of r.parts) addPart(line.product, line.unit, p);
      addProduct(line.product, line.unit, D(line.ordered), D(line.invoiced), r.orderValue, D(line.invoicedValue));
      ov = ov.plus(r.orderValue);
      iv = iv.plus(line.invoicedValue);
      supplied = supplied.plus(r.supplied);
      comparable = comparable.plus(r.comparable);
      lines += 1;
      if (D(line.invoiced).greaterThanOrEqualTo(line.ordered) && sameUnit(line)) linesSupplied += 1;
      if (r.row.status !== "MATCHED") exceptions += 1;
    }
    for (const e of o.extras) {
      rows.push({ product: e.product, unit: e.unit, ordered: null, invoiced: qty(D(e.quantity)), variance: signedQty(D(e.quantity)), orderPrice: null, invoicePrice: D(e.quantity).isZero() ? null : fixed(D(e.value).dividedBy(e.quantity)), orderValue: null, invoiceValue: fixed(D(e.value)), status: "ADDITIONAL", note: null });
      addPart(e.product, e.unit, { key: "additional", quantity: D(e.quantity), amount: D(e.value) });
      addProduct(e.product, e.unit, ZERO, D(e.quantity), ZERO, D(e.value));
      iv = iv.plus(e.value);
      exceptions += 1;
    }
    orderTotal = orderTotal.plus(ov);
    invoiceTotal = invoiceTotal.plus(iv);
    const t = trend.get(o.invoiceDate) ?? { orderValue: ZERO, invoiceValue: ZERO };
    trend.set(o.invoiceDate, { orderValue: t.orderValue.plus(ov), invoiceValue: t.invoiceValue.plus(iv) });
    const { lines: _lines, extras: _extras, ...head } = o;
    void _lines;
    void _extras;
    return { ...head, rows, orderValue: fixed(ov), invoiceValue: fixed(iv), variance: fixed(iv.minus(ov)) };
  });

  const variance = invoiceTotal.minus(orderTotal);
  return {
    orders,
    summary: {
      orderValue: fixed(orderTotal),
      invoiceValue: fixed(invoiceTotal),
      variance: fixed(variance),
      variancePercent: orderTotal.isZero() ? null : variance.dividedBy(orderTotal).times(100).toFixed(1),
      fulfilmentPercent: comparable.isZero() ? null : supplied.dividedBy(comparable).times(100).toFixed(1),
      lines,
      linesSupplied,
      exceptions,
      bridge: BRIDGE_KEYS.filter((k) => bridge.has(k)).map((k) => {
        const s = bridge.get(k)!;
        const items = [...s.items.values()].sort((a, b) => b.amount.abs().comparedTo(a.amount.abs()));
        return { key: k, label: BRIDGE_LABELS[k], amount: fixed(s.amount), items: items.map((i) => ({ product: i.product, unit: i.unit, quantity: signedQty(i.quantity), amount: fixed(i.amount) })) };
      }),
      products: [...products.values()]
        .sort((a, b) => Prisma.Decimal.max(b.orderValue, b.invoiceValue).comparedTo(Prisma.Decimal.max(a.orderValue, a.invoiceValue)))
        .map((p) => ({ product: p.product, unit: p.unit, ordered: qty(p.ordered), invoiced: qty(p.invoiced), orderValue: fixed(p.orderValue), invoiceValue: fixed(p.invoiceValue), difference: fixed(p.invoiceValue.minus(p.orderValue)) })),
    },
    trend: [...trend.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, t]) => ({ date, orderValue: fixed(t.orderValue), invoiceValue: fixed(t.invoiceValue) })),
  };
}
