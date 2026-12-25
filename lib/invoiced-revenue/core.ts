import { Prisma } from "@prisma/client";
import type { DifferenceReason } from "@/lib/invoice-differences/core";

/**
 * Milestone 53 -- invoiced revenue, price variance, gross profit and lost-sales categories (pure).
 *
 * Revenue is the net (ex-VAT) value of SAP invoices, and only where SAP's own numbers prove it:
 *   - net = invoice total - VAT total (SAP's header arithmetic, after any document discount);
 *   - a SAP CSV import's LINE values count as net only when they add up to its pre-VAT sub total (or to that net).
 * The VAT treatment of SAP CSV line totals has never been confirmed in general (docs/milestones/m12-metric-
 * definitions.md), so an import whose numbers do not prove it stays "VAT treatment not confirmed" and is shown
 * separately, never added. An invoice typed into SalesFlow ("Record invoice", retired in M50) is not a SAP
 * document and is never revenue. Credit notes carry one amount with no VAT split, so they are shown beside revenue
 * and never subtracted from it. Currencies are never added together.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);

export type InvoiceSource = "CSV_IMPORT" | "SALESFLOW_RECORD" | "DOCUMENT_UPLOAD";

/**
 * ACTUAL      net known from SAP's own numbers -> revenue
 * UNCONFIRMED SAP import whose numbers do not show whether its values include VAT -> shown, not added
 * RECORDED    typed in SalesFlow, not a SAP invoice -> shown, not added
 */
export type RevenueBasis = "ACTUAL" | "UNCONFIRMED" | "RECORDED";

export const BASIS_LABELS: Record<RevenueBasis, string> = {
  ACTUAL: "Actual — SAP invoice, excluding VAT",
  UNCONFIRMED: "SAP import — VAT treatment not confirmed (not added)",
  RECORDED: "Recorded in SalesFlow — not a SAP invoice (not added)",
};

export type InvoiceForBasis = {
  source: InvoiceSource;
  subtotal: Prisma.Decimal.Value | null;
  taxTotal: Prisma.Decimal.Value | null;
  total: Prisma.Decimal.Value | null;
  lines: { lineTotal: Prisma.Decimal.Value | null; netAmount: Prisma.Decimal.Value | null }[];
};

export type InvoiceBasis = {
  basis: RevenueBasis;
  /** Net (ex-VAT) value of the invoice: set for ACTUAL only. */
  net: string | null;
  vat: string | null;
  gross: string | null;
  /** Whether each line's own value is known to be net (needed for per-line reports: products, prices, profit). */
  lineNetKnown: boolean;
  /** For UNCONFIRMED and RECORDED: the value as stored (line values, else the header total), labelled, never added. */
  storedValue: string | null;
  /** How the basis was decided, for the drill-down. */
  reason: string;
};

/** Rounding allowance when comparing a sum of n rounded lines with a header figure. */
export function tolerance(lineCount: number): Prisma.Decimal {
  return D("0.01").plus(D("0.005").times(lineCount));
}

const close = (a: Prisma.Decimal, b: Prisma.Decimal, tol: Prisma.Decimal) => a.minus(b).abs().lessThanOrEqualTo(tol);

export function classifyInvoice(inv: InvoiceForBasis): InvoiceBasis {
  const total = inv.total === null ? null : D(inv.total);
  const tax = inv.taxTotal === null ? null : D(inv.taxTotal);
  const subtotal = inv.subtotal === null ? null : D(inv.subtotal);
  const lineValues = inv.lines.map((l) => (l.netAmount ?? l.lineTotal) === null ? null : D((l.netAmount ?? l.lineTotal)!));
  const allLineValues = lineValues.length > 0 && lineValues.every((v) => v !== null);
  const linesSum = allLineValues ? lineValues.reduce((s: Prisma.Decimal, v) => s.plus(v!), ZERO) : null;
  const storedValue = (linesSum ?? total)?.toFixed(2) ?? null;
  const tol = tolerance(inv.lines.length);

  if (inv.source === "SALESFLOW_RECORD") {
    return { basis: "RECORDED", net: null, vat: null, gross: null, lineNetKnown: false, storedValue, reason: "Typed in SalesFlow from the order's prices; not a SAP document." };
  }

  // Net from SAP's header: total minus VAT. With no VAT figure, only when the sub total, the total and the lines all
  // agree (zero VAT, shown by SAP's own numbers rather than assumed).
  let net: Prisma.Decimal | null = null;
  let how = "";
  if (total !== null && tax !== null) {
    net = total.minus(tax);
    how = "net = SAP total − VAT";
  } else if (total !== null && tax === null && subtotal !== null && close(subtotal, total, D("0.01")) && linesSum !== null && close(linesSum, total, tol)) {
    net = total;
    how = "no VAT: SAP sub total, total and lines agree";
  }

  if (inv.source === "DOCUMENT_UPLOAD") {
    // Verified in M50: net, VAT and gross were checked line by line against the document before saving.
    if (net === null) return { basis: "UNCONFIRMED", net: null, vat: null, gross: null, lineNetKnown: false, storedValue, reason: "Verified upload without VAT and total figures." };
    return { basis: "ACTUAL", net: net.toFixed(2), vat: tax?.toFixed(2) ?? "0.00", gross: total!.toFixed(2), lineNetKnown: allLineValues, storedValue: null, reason: `Verified SAP invoice document; ${how}.` };
  }

  // SAP CSV import.
  if (net === null) {
    return { basis: "UNCONFIRMED", net: null, vat: null, gross: null, lineNetKnown: false, storedValue, reason: "SAP import without a VAT total and total that show the net." };
  }
  const linesAreNet = linesSum !== null && ((subtotal !== null && close(linesSum, subtotal, tol)) || close(linesSum, net, tol));
  return {
    basis: "ACTUAL",
    net: net.toFixed(2),
    vat: tax?.toFixed(2) ?? "0.00",
    gross: total!.toFixed(2),
    lineNetKnown: linesAreNet,
    storedValue: null,
    reason: `SAP import; ${how}.${linesAreNet ? " Line values add up to the pre-VAT sub total, so they are net." : " Line values do not add up to the net, so they are not used per product."}`,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Price variance: invoiced net unit price vs the order's price (both ex-VAT).

export type PriceComparisonInput = {
  invoicedQuantity: Prisma.Decimal.Value;
  invoicedNet: Prisma.Decimal.Value;
  invoiceUnit: string | null;
  invoiceCurrency: string | null;
  orderLine: { unit: string; currency: string; unitPrice: Prisma.Decimal.Value | null } | null;
};

export type PriceComparison =
  | { compared: true; invoicedUnitPrice: string; orderUnitPrice: string; perUnit: string; value: string; direction: "BELOW" | "ABOVE" | "SAME" }
  | { compared: false; why: "NO_ORDER_LINE" | "NO_ORDER_PRICE" | "UNIT_DIFFERS" | "CURRENCY_DIFFERS" | "NO_QUANTITY" };

export const NOT_COMPARED_LABELS: Record<Extract<PriceComparison, { compared: false }>["why"], string> = {
  NO_ORDER_LINE: "not matched to an order line",
  NO_ORDER_PRICE: "the order line has no price",
  UNIT_DIFFERS: "invoiced in another unit",
  CURRENCY_DIFFERS: "invoice and order in different currencies",
  NO_QUANTITY: "no quantity on the invoice line",
};

const norm = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();

/** Half a cent per unit either way counts as the same price (invoice unit prices are rounded). */
export const SAME_PRICE_PER_UNIT = D("0.005");

export function comparePrice(i: PriceComparisonInput): PriceComparison {
  const qty = D(i.invoicedQuantity);
  if (qty.lessThanOrEqualTo(0)) return { compared: false, why: "NO_QUANTITY" };
  if (!i.orderLine) return { compared: false, why: "NO_ORDER_LINE" };
  if (i.orderLine.unitPrice === null) return { compared: false, why: "NO_ORDER_PRICE" };
  if (norm(i.invoiceCurrency) !== norm(i.orderLine.currency)) return { compared: false, why: "CURRENCY_DIFFERS" };
  if (norm(i.invoiceUnit) !== "" && norm(i.invoiceUnit) !== norm(i.orderLine.unit)) return { compared: false, why: "UNIT_DIFFERS" };
  const invoicedUnit = D(i.invoicedNet).dividedBy(qty);
  const orderUnit = D(i.orderLine.unitPrice);
  const perUnit = invoicedUnit.minus(orderUnit);
  const direction = perUnit.abs().lessThanOrEqualTo(SAME_PRICE_PER_UNIT) ? "SAME" : perUnit.greaterThan(0) ? "ABOVE" : "BELOW";
  const value = direction === "SAME" ? ZERO : D(i.invoicedNet).minus(orderUnit.times(qty));
  return { compared: true, invoicedUnitPrice: invoicedUnit.toFixed(4), orderUnitPrice: orderUnit.toFixed(4), perUnit: perUnit.toFixed(4), value: value.toFixed(2), direction };
}

// ---------------------------------------------------------------------------------------------------------------
// Gross profit (goods only): net revenue minus buying cost, on lines whose cost is known. A missing cost is never
// zero: the figure is complete only when every line is costed; otherwise it says how many are.

export type CostedLine = { net: Prisma.Decimal.Value; quantity: Prisma.Decimal.Value; unitCost: Prisma.Decimal.Value | null };

export type GrossProfit = {
  lines: number;
  costedLines: number;
  complete: boolean;
  revenueCosted: string;
  cost: string;
  grossProfit: string;
  /** Gross profit / revenue on the costed lines, 1 decimal; null when there is no costed revenue. */
  marginPercent: string | null;
  revenueUncosted: string;
};

export function grossProfit(lines: readonly CostedLine[]): GrossProfit {
  let costed = 0;
  let revenue = ZERO;
  let cost = ZERO;
  let uncosted = ZERO;
  for (const l of lines) {
    if (l.unitCost === null) {
      uncosted = uncosted.plus(D(l.net));
      continue;
    }
    costed += 1;
    revenue = revenue.plus(D(l.net));
    cost = cost.plus(D(l.unitCost).times(D(l.quantity)));
  }
  const gp = revenue.minus(cost);
  return {
    lines: lines.length,
    costedLines: costed,
    complete: lines.length > 0 && costed === lines.length,
    revenueCosted: revenue.toFixed(2),
    cost: cost.toFixed(2),
    grossProfit: gp.toFixed(2),
    marginPercent: revenue.greaterThan(0) ? gp.dividedBy(revenue).times(100).toFixed(1) : null,
    revenueUncosted: uncosted.toFixed(2),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Lost-sales categories. Only goods the business could not supply are lost sales; what the customer cancelled or
// reduced, substitutions, corrections and open questions are their own categories and are never added to lost.

export type LostCategory =
  | "LOST_AT_PICKING"
  | "LOST_AT_INVOICING"
  | "CUSTOMER_CANCELLED"
  | "SUBSTITUTED"
  | "AWAITING_DECISION"
  | "AWAITING_FURTHER_INVOICE"
  | "INVOICING_CORRECTION";

export const LOST_CATEGORY_LABELS: Record<LostCategory, string> = {
  LOST_AT_PICKING: "Lost sale — not available at picking (customer will not take it)",
  LOST_AT_INVOICING: "Lost sale — not available at invoicing (recorded by a person)",
  CUSTOMER_CANCELLED: "Customer cancelled or reduced — not a lost sale",
  SUBSTITUTED: "Substituted — not a lost sale",
  AWAITING_DECISION: "Awaiting the customer's decision — not lost yet",
  AWAITING_FURTHER_INVOICE: "Still to be invoiced on another invoice — not lost",
  INVOICING_CORRECTION: "Invoicing correction, order entry error, left off or other — not a lost sale",
};

export const IS_LOST_SALE: Record<LostCategory, boolean> = {
  LOST_AT_PICKING: true,
  LOST_AT_INVOICING: true,
  CUSTOMER_CANCELLED: false,
  SUBSTITUTED: false,
  AWAITING_DECISION: false,
  AWAITING_FURTHER_INVOICE: false,
  INVOICING_CORRECTION: false,
};

export function categoryForInvoicingReason(reason: DifferenceReason): LostCategory {
  switch (reason) {
    case "NOT_AVAILABLE_AT_INVOICING":
      return "LOST_AT_INVOICING";
    case "CUSTOMER_CANCELLED":
    case "CUSTOMER_REDUCED_AT_INVOICING":
      return "CUSTOMER_CANCELLED";
    case "SUBSTITUTED_ON_INVOICE":
      return "SUBSTITUTED";
    case "AWAITING_FURTHER_INVOICE":
      return "AWAITING_FURTHER_INVOICE";
    default:
      return "INVOICING_CORRECTION";
  }
}

/** Which price values a lost quantity: the invoiced net unit price of that order line when one exists, else the order's. */
export type ValuedBy = "INVOICED_PRICE" | "ORDER_PRICE" | "UNPRICED";

export function chooseLostPrice(invoicedUnitPrice: string | null, orderUnitPrice: Prisma.Decimal.Value | null): { price: string | null; by: ValuedBy } {
  if (invoicedUnitPrice !== null) return { price: invoicedUnitPrice, by: "INVOICED_PRICE" };
  if (orderUnitPrice !== null) return { price: D(orderUnitPrice).toFixed(4), by: "ORDER_PRICE" };
  return { price: null, by: "UNPRICED" };
}

export type LostBucket = { category: LostCategory; currency: string; lines: number; value: string; unpricedLines: number; atInvoicedPrice: number; atOrderPrice: number };

export type LostEntry = { category: LostCategory; currency: string; quantity: Prisma.Decimal.Value; invoicedUnitPrice: string | null; orderUnitPrice: Prisma.Decimal.Value | null };

export function bucketLost(entries: readonly LostEntry[]): LostBucket[] {
  const map = new Map<string, { b: LostBucket; v: Prisma.Decimal }>();
  for (const e of entries) {
    if (D(e.quantity).lessThanOrEqualTo(0)) continue;
    const currency = norm(e.currency) || "NOT RECORDED";
    const key = `${e.category}|${currency}`;
    const slot = map.get(key) ?? { b: { category: e.category, currency, lines: 0, value: "0.00", unpricedLines: 0, atInvoicedPrice: 0, atOrderPrice: 0 }, v: ZERO };
    slot.b.lines += 1;
    const { price, by } = chooseLostPrice(e.invoicedUnitPrice, e.orderUnitPrice);
    if (price === null) slot.b.unpricedLines += 1;
    else {
      slot.v = slot.v.plus(D(price).times(D(e.quantity)));
      if (by === "INVOICED_PRICE") slot.b.atInvoicedPrice += 1;
      else slot.b.atOrderPrice += 1;
    }
    slot.b.value = slot.v.toFixed(2);
    map.set(key, slot);
  }
  const order = Object.keys(LOST_CATEGORY_LABELS) as LostCategory[];
  return [...map.values()].map((s) => s.b).sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.currency.localeCompare(b.currency));
}
