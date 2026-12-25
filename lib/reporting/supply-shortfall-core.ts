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
  for (const line of lines) {
    const product = line.sapItemCode?.trim().toUpperCase() || line.productId || line.description.trim().toLowerCase();
    const unit = norm(line.unit);
    const key = `${product}|${unit}|${line.currency}`;
    let row = rows.get(key);
    if (!row) {
      row = { key, sapItemCode: line.sapItemCode, description: line.description, unit, currency: line.currency, priceMin: null, priceMax: null, orderedQty: 0, orderedValue: 0, suppliedQty: 0, suppliedValue: 0, shortQty: 0, lostValue: 0, awaitingQty: 0, otherQty: 0, unpricedQty: 0, notes: [] };
      rows.set(key, row);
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
    }
    row.shortQty += short;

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
