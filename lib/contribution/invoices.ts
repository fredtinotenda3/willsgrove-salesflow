import { Prisma } from "@prisma/client";
import type { OrderContribution } from "@/lib/contribution/core";

/**
 * Milestone 19 -- the invoice side of the contribution (pure).
 *
 * Decision (M19, revised in M53): order prices exclude VAT, and SAP fiscal
 * invoices add VAT on top (verified on the invoice example in M50). So the
 * invoice is compared with its order on its NET value -- total minus the VAT
 * SAP records -- and on its total only when SAP records no VAT figure. This
 * check exists to CATCH an invoice whose net differs from the order it was
 * raised for: it is flagged (never silently corrected), so a keyed price or a
 * missing line slips nothing past the report.
 *
 * "Contribution per invoice": an invoice that belongs to exactly one order,
 * where that order has exactly one invoice, carries that order's own figures.
 * An invoice that covers several orders, or an order covered by several
 * invoices, is shown as "not on one order" and counted -- a split is never
 * guessed.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const HALF_CENT = D("0.005");

export type InvoiceLineInput = {
  /** The order the invoice line was matched to; null when it is not matched. */
  matchedOrderId: string | null;
  quantityInvoiced: string;
  /** The matched order line's approved price (else the customer's); null when the order line has none. */
  orderUnitPrice: string | null;
};

export type InvoiceInput = {
  invoiceId: string;
  number: string;
  currency: string | null;
  /** The invoice header total as recorded; null when not recorded. */
  total: string | null;
  /** The VAT total SAP records; null when not recorded (then the total is compared as it is). */
  vat?: string | null;
  lines: InvoiceLineInput[];
};

export type InvoiceCheck = {
  status: "MATCHES" | "DIFFERS" | "NO_TOTAL" | "CANNOT_CHECK";
  invoiceTotal: string | null;
  orderAmount: string | null;
  /** Invoice total minus the order amount. */
  difference: string | null;
  note: string | null;
};

/**
 * Compares an invoice's total with what its order says it should be: the
 * invoiced quantity of each line x the order line's price. The tolerance is
 * half a cent per line, because each invoice line is rounded to the cent.
 */
export function checkInvoiceAgainstOrder(invoice: InvoiceInput): InvoiceCheck {
  // Net = total - VAT when SAP records the VAT; otherwise the total as recorded.
  const compared = invoice.total === null ? null : invoice.vat !== undefined && invoice.vat !== null ? D(invoice.total).minus(D(invoice.vat)) : D(invoice.total);
  const none = { invoiceTotal: compared === null ? null : compared.toFixed(2), orderAmount: null, difference: null };
  if (invoice.lines.length === 0) return { status: "CANNOT_CHECK", ...none, note: "The invoice has no lines to compare." };
  const orderIds = new Set(invoice.lines.map((l) => l.matchedOrderId));
  if (orderIds.has(null)) return { status: "CANNOT_CHECK", ...none, note: "Some invoice lines are not matched to an order line." };
  if (orderIds.size > 1) return { status: "CANNOT_CHECK", ...none, note: "The invoice covers more than one order." };
  if (invoice.lines.some((l) => l.orderUnitPrice === null)) return { status: "CANNOT_CHECK", ...none, note: "An order line has no price to compare against." };
  const amount = invoice.lines.reduce((s, l) => s.plus(D(l.quantityInvoiced).times(D(l.orderUnitPrice!))), D(0));
  if (compared === null) return { status: "NO_TOTAL", invoiceTotal: null, orderAmount: amount.toFixed(2), difference: null, note: "The invoice total is not recorded." };
  const diff = compared.minus(amount);
  const tolerance = HALF_CENT.times(invoice.lines.length);
  if (diff.abs().lessThanOrEqualTo(tolerance)) return { status: "MATCHES", invoiceTotal: compared.toFixed(2), orderAmount: amount.toFixed(2), difference: "0.00", note: null };
  const basis = invoice.vat !== undefined && invoice.vat !== null ? "net of VAT" : "total (SAP recorded no VAT figure)";
  return {
    status: "DIFFERS",
    invoiceTotal: compared.toFixed(2),
    orderAmount: amount.toFixed(2),
    difference: diff.toFixed(2),
    note: `The invoice ${basis} is ${diff.abs().toFixed(2)} ${diff.isPositive() ? "above" : "below"} the order amount (order prices exclude VAT); check the invoice.`,
  };
}

export type InvoiceContributionRow = {
  invoiceId: string;
  number: string;
  kind: "ONE_ORDER" | "NOT_ON_ONE_ORDER";
  orderId: string | null;
  orderReference: string | null;
  check: InvoiceCheck;
  /** The order's figures, for ONE_ORDER rows only. */
  order: OrderContribution | null;
  reason: string | null;
};

/** Builds the per-invoice rows for a trip's orders. */
export function buildInvoiceRows(orders: readonly OrderContribution[], invoices: readonly InvoiceInput[]): { rows: InvoiceContributionRow[]; notOnOneOrder: number; differing: number; ordersWithoutInvoice: OrderContribution[] } {
  const byId = new Map(orders.map((o) => [o.orderId, o]));
  const invoicesPerOrder = new Map<string, number>();
  for (const inv of invoices) {
    for (const id of new Set(inv.lines.map((l) => l.matchedOrderId).filter((v): v is string => v !== null))) invoicesPerOrder.set(id, (invoicesPerOrder.get(id) ?? 0) + 1);
  }
  const rows: InvoiceContributionRow[] = invoices.map((inv) => {
    const matched = [...new Set(inv.lines.map((l) => l.matchedOrderId).filter((v): v is string => v !== null))];
    const check = checkInvoiceAgainstOrder(inv);
    const unmatchedLines = inv.lines.some((l) => l.matchedOrderId === null);
    if (matched.length === 1 && !unmatchedLines && (invoicesPerOrder.get(matched[0]) ?? 0) === 1 && byId.has(matched[0])) {
      const order = byId.get(matched[0])!;
      return { invoiceId: inv.invoiceId, number: inv.number, kind: "ONE_ORDER", orderId: order.orderId, orderReference: order.reference, check, order, reason: null };
    }
    const reason = matched.length > 1 ? "Covers several orders" : unmatchedLines ? "Has lines not matched to an order" : matched.length === 1 && (invoicesPerOrder.get(matched[0]) ?? 0) > 1 ? "The order is covered by several invoices" : "Not matched to an order on this trip";
    return { invoiceId: inv.invoiceId, number: inv.number, kind: "NOT_ON_ONE_ORDER", orderId: matched.length === 1 ? matched[0] : null, orderReference: matched.length === 1 ? (byId.get(matched[0])?.reference ?? null) : null, check, order: null, reason };
  });
  const covered = new Set(invoices.flatMap((i) => i.lines.map((l) => l.matchedOrderId).filter((v): v is string => v !== null)));
  return {
    rows,
    notOnOneOrder: rows.filter((r) => r.kind === "NOT_ON_ONE_ORDER").length,
    differing: rows.filter((r) => r.check.status === "DIFFERS").length,
    ordersWithoutInvoice: orders.filter((o) => !covered.has(o.orderId)),
  };
}
