import "server-only";
import type { LostSalesAnalyticsPeriod } from "@/lib/lost-sales/analytics-validation";
import { getShortageReport } from "@/lib/lost-sales/shortage-report-queries";
import { getOrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";

/**
 * What we sold against what we could not supply, per currency and period. M91: both by the date on the order and from the
 * two reports that own the figures, so the lost bar equals the lost sales page and the sold bar equals "Ordered and
 * invoiced" for the same dates. Before, sales stood on the invoice date and losses on the day a shortage was recorded.
 */
export type EarnedVsLostPoint = { bucket: string; label: string; invoiced: number; estimatedLost: number };
export type EarnedVsLostSeries = { currency: string; points: EarnedVsLostPoint[]; totals: { currency: string; invoiced: number; estimatedLost: number } };
export type EarnedVsLostResult = { period: LostSalesAnalyticsPeriod; dateFrom: string; dateTo: string; series: EarnedVsLostSeries[]; /** Short lines with no price: in no bar. */ unpricedShortages: number };

const CURRENCIES = ["USD", "ZWG"] as const;

/** dateFrom/dateTo are inclusive YYYY-MM-DD. */
export async function getEarnedVsLost(params: { dateFrom: string; dateTo: string; period: LostSalesAnalyticsPeriod }): Promise<EarnedVsLostResult> {
  const all = await Promise.all(
    CURRENCIES.map(async (currency) => {
      const [trend, shortage] = await Promise.all([
        getOrderVsInvoiceTrend({ ...params, currency }),
        getShortageReport({ from: params.dateFrom, to: params.dateTo, currency, customerId: null, productId: null, period: params.period }),
      ]);
      const lost = new Map(shortage.points.map((p) => [p.bucket, p.lost]));
      const points = trend.points.map((p) => ({ bucket: p.bucket, label: p.label, invoiced: p.invoiced, estimatedLost: lost.get(p.bucket) ?? 0 }));
      return { series: { currency, points, totals: { currency, invoiced: trend.totals.invoiced, estimatedLost: shortage.totals.lost } }, unpriced: shortage.totals.unpriced };
    }),
  );
  return {
    ...params,
    series: all.map((a) => a.series).filter((s) => s.totals.invoiced > 0 || s.totals.estimatedLost > 0),
    unpricedShortages: all.reduce((sum, a) => sum + a.unpriced, 0),
  };
}
