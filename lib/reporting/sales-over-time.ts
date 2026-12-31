import type { ShortageReport } from "@/lib/lost-sales/shortage-report";
import type { OrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";

/**
 * Milestone 92 -- what became of what customers ordered, by order date, in one chart: invoiced, not supplied, waiting for
 * its invoice. It replaces three charts of the same orders. Pure: the figures are those of the two reports that own them.
 * What is left is a difference in price or quantity, or an invoice line not linked to its order; below zero when SAP invoiced more than was ordered. It is shown, so the
 * parts always add up to the ordered value, by day, week or month.
 */
export type SalesPoint = { bucket: string; label: string; orders: number; ordered: number; invoiced: number; lost: number; waiting: number; other: number };
export type SalesOverTime = { currency: string; points: SalesPoint[]; totals: Omit<SalesPoint, "bucket" | "label">; unpriced: number; unproven: number; /** False when the caller has no lost sales for these filters: then `lost` holds everything not invoiced. */ splitsLost: boolean };

const cents = (n: number) => Math.round(n * 100) / 100;

export function salesOverTime(trend: OrderVsInvoiceTrend, shortage: Pick<ShortageReport, "points" | "totals"> | null): SalesOverTime {
  const lostBy = new Map(shortage?.points.map((p) => [p.bucket, p.lost]));
  const points = trend.points.map((p): SalesPoint => {
    const left = cents(p.ordered - p.invoiced - p.waiting);
    const lost = shortage ? (lostBy.get(p.bucket) ?? 0) : Math.max(0, left);
    return { bucket: p.bucket, label: p.label, orders: p.orders, ordered: p.ordered, invoiced: p.invoiced, waiting: p.waiting, lost, other: cents(left - lost) };
  });
  const sum = (of: (p: SalesPoint) => number) => cents(points.reduce((s, p) => s + of(p), 0));
  return {
    currency: trend.currency,
    points,
    totals: { orders: trend.totals.orders, ordered: trend.totals.ordered, invoiced: trend.totals.invoiced, waiting: trend.totals.waiting, lost: shortage ? shortage.totals.lost : sum((p) => p.lost), other: sum((p) => p.other) },
    unpriced: trend.totals.unpriced,
    unproven: trend.unproven,
    splitsLost: shortage !== null,
  };
}
