/**
 * M58 -- "what did we supply, and what did we fail to supply", per product. Pure.
 *
 * One row per product + unit + currency, so quantities in different units and money in different currencies are
 * never added together. Ordered comes from the order lines; supplied from SAP invoice lines matched to them; short
 * from the recorded shortages. Whatever is left is reported as what it is: not compared yet, or compared and neither
 * invoiced nor recorded as short.
 */
export type ShortfallLine = {
  /** Has this order been compared with its invoice? Decides how a quantity with no invoice and no shortage is read. */
  compared: boolean;
  sapItemCode: string | null;
  productId: string | null;
  description: string;
  unit: string | null;
  currency: string;
  quantity: number;
  /** The selling price saved on the line (approved, else entered). Null = not priced; never replaced by zero. */
  unitPrice: number | null;
  invoiceLines: { quantity: number; unit: string | null; value: number | null; currency: string | null }[];
  shortages: { quantity: number; unitPrice: number | null }[];
  /** M68: who asked, to count orders and customers; and the buying cost frozen on the line, in the same unit. */
  orderId?: string;
  customerId?: string;
  unitCost?: number | null;
};

export type ShortfallRow = {
  key: string;
  sapItemCode: string | null;
  description: string;
  unit: string;
  currency: string;
  priceMin: number | null;
  priceMax: number | null;
  orderedQty: number;
  orderedValue: number;
  suppliedQty: number;
  suppliedValue: number;
  shortQty: number;
  lostValue: number;
  awaitingQty: number;
  otherQty: number;
  /** M68: ordered on orders already compared with their invoice. Only there is it known what was unavailable. */
  comparedQty: number;
  ordersCompared: number;
  ordersShort: number;
  customersShort: number;
  /** Lost sales less what the goods would have cost; null when any short quantity has no price or no cost. */
  lostMargin: number | null;
  /** Ordered quantity on lines with no price: missing from orderedValue. */
  unpricedQty: number;
  /** Invoice lines in another unit or currency, or without a value: the row's figures do not include them in full. */
  notes: string[];
};

export type ShortfallTotals = { currency: string; orderedValue: number; suppliedValue: number; lostValue: number };

const round = (n: number) => Math.round(n * 10_000) / 10_000;
const norm = (u: string | null) => (u ?? "").trim().toUpperCase();

export function aggregateShortfall(lines: ShortfallLine[]): { rows: ShortfallRow[]; totals: ShortfallTotals[] } {
  const rows = new Map<string, ShortfallRow>();
  const seen = new Map<string, { compared: Set<string>; short: Set<string>; customers: Set<string> }>();
  for (const line of lines) {
    const product = line.sapItemCode?.trim().toUpperCase() || line.productId || line.description.trim().toLowerCase();
    const unit = norm(line.unit);
    const key = `${product}|${unit}|${line.currency}`;
    let row = rows.get(key);
    if (!row) {
      row = { key, sapItemCode: line.sapItemCode, description: line.description, unit, currency: line.currency, priceMin: null, priceMax: null, orderedQty: 0, orderedValue: 0, suppliedQty: 0, suppliedValue: 0, shortQty: 0, lostValue: 0, awaitingQty: 0, otherQty: 0, comparedQty: 0, ordersCompared: 0, ordersShort: 0, customersShort: 0, lostMargin: 0, unpricedQty: 0, notes: [] };
      rows.set(key, row);
      seen.set(key, { compared: new Set(), short: new Set(), customers: new Set() });
    }
    const note = (text: string) => {
      if (!row!.notes.includes(text)) row!.notes.push(text);
    };

    row.orderedQty += line.quantity;
    if (line.unitPrice === null || line.unitPrice <= 0) row.unpricedQty += line.quantity;
    else {
      row.orderedValue += line.quantity * line.unitPrice;
      row.priceMin = row.priceMin === null ? line.unitPrice : Math.min(row.priceMin, line.unitPrice);
      row.priceMax = row.priceMax === null ? line.unitPrice : Math.max(row.priceMax, line.unitPrice);
    }

    let supplied = 0;
    let otherUnit = false;
    for (const invoice of line.invoiceLines) {
      if (invoice.unit && unit && norm(invoice.unit) !== unit) {
        otherUnit = true;
        note(`Invoiced in ${norm(invoice.unit)}: quantity not added`);
      } else supplied += invoice.quantity;
      if (invoice.value === null) note("Some invoice lines have no value");
      else if (invoice.currency && invoice.currency !== line.currency) note(`Invoiced in ${invoice.currency}: value not added`);
      else row.suppliedValue += invoice.value;
    }
    row.suppliedQty += supplied;

    let short = 0;
    for (const shortage of line.shortages) {
      short += shortage.quantity;
      const price = shortage.unitPrice ?? line.unitPrice;
      if (price === null || price <= 0) note("Some short quantity has no price");
      else row.lostValue += shortage.quantity * price;
      if (price === null || price <= 0 || line.unitCost === null || line.unitCost === undefined) row.lostMargin = null;
      else if (row.lostMargin !== null) row.lostMargin += shortage.quantity * (price - line.unitCost);
    }
    row.shortQty += short;
    if (line.compared) {
      const who = seen.get(key)!;
      row.comparedQty += line.quantity;
      if (line.orderId) who.compared.add(line.orderId);
      if (short > 0 && line.orderId) who.short.add(line.orderId);
      if (short > 0 && line.customerId) who.customers.add(line.customerId);
      row.ordersCompared = who.compared.size;
      row.ordersShort = who.short.size;
      row.customersShort = who.customers.size;
    }

    // A quantity in another unit cannot be subtracted from the ordered quantity, so no remainder is claimed.
    const remainder = otherUnit ? 0 : Math.max(0, line.quantity - supplied - short);
    if (line.compared) row.otherQty += remainder;
    else row.awaitingQty += remainder;
  }

  const out = [...rows.values()].map((r) => ({
    ...r,
    orderedQty: round(r.orderedQty),
    orderedValue: round(r.orderedValue),
    suppliedQty: round(r.suppliedQty),
    suppliedValue: round(r.suppliedValue),
    shortQty: round(r.shortQty),
    lostValue: round(r.lostValue),
    awaitingQty: round(r.awaitingQty),
    otherQty: round(r.otherQty),
    comparedQty: round(r.comparedQty),
    lostMargin: r.lostMargin === null ? null : round(r.lostMargin),
    unpricedQty: round(r.unpricedQty),
  }));
  // Biggest loss first, so the top of the list is what to buy.
  out.sort((a, b) => b.lostValue - a.lostValue || b.shortQty - a.shortQty || b.orderedValue - a.orderedValue || a.description.localeCompare(b.description));

  const totals = new Map<string, ShortfallTotals>();
  for (const r of out) {
    const t = totals.get(r.currency) ?? { currency: r.currency, orderedValue: 0, suppliedValue: 0, lostValue: 0 };
    t.orderedValue = round(t.orderedValue + r.orderedValue);
    t.suppliedValue = round(t.suppliedValue + r.suppliedValue);
    t.lostValue = round(t.lostValue + r.lostValue);
    totals.set(r.currency, t);
  }
  return { rows: out, totals: [...totals.values()].sort((a, b) => b.orderedValue - a.orderedValue) };
}

/** Below this many compared orders a share says little: one order of one is "100% unavailable". */
export const MIN_ORDERS_FOR_RATE = 3;

export type UnavailableProduct = { key: string; name: string; unit: string; currency: string; requested: number; unavailable: number; rate: number; ordersShort: number; ordersCompared: number; customersShort: number; lostValue: number; lostMargin: number | null; enough: boolean; /** Change of the share against the earlier period, in points; null when that period has too few orders. */ change: number | null };

/**
 * Milestone 68 -- the products customers could not get: unavailable / requested, on compared orders only. Products
 * asked for on at least MIN_ORDERS_FOR_RATE compared orders come first, by share; the others follow, marked as few.
 */
export function mostUnavailable(rows: readonly ShortfallRow[], earlier: readonly ShortfallRow[], limit = 8): UnavailableProduct[] {
  const rate = (r: ShortfallRow) => Math.min(1, r.shortQty / r.comparedQty);
  const before = new Map(earlier.filter((r) => r.comparedQty > 0 && r.ordersCompared >= MIN_ORDERS_FOR_RATE).map((r) => [r.key, rate(r)]));
  return rows
    .filter((r) => r.shortQty > 0 && r.comparedQty > 0)
    .map((r) => ({ key: r.key, name: r.description, unit: r.unit, currency: r.currency, requested: r.comparedQty, unavailable: r.shortQty, rate: rate(r), ordersShort: r.ordersShort, ordersCompared: r.ordersCompared, customersShort: r.customersShort, lostValue: r.lostValue, lostMargin: r.lostMargin, enough: r.ordersCompared >= MIN_ORDERS_FOR_RATE, change: before.has(r.key) && r.ordersCompared >= MIN_ORDERS_FOR_RATE ? Math.round((rate(r) - before.get(r.key)!) * 100) : null }))
    .sort((a, b) => Number(b.enough) - Number(a.enough) || b.rate - a.rate || b.lostValue - a.lostValue || b.unavailable - a.unavailable)
    .slice(0, limit);
}
