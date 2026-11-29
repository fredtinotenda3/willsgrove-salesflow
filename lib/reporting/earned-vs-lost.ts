/**
 * "What we get vs what we lose" by day / week / month.
 *
 *   Invoiced (money we get)  SapInvoiceLine.lineTotal of SAP invoices that are
 *                            not cancelled/reversed, by invoiceDate -- the same
 *                            qualifying rule as the revenue reports
 *                            (lib/reporting/customer-activity-queries.ts),
 *                            but including invoices not yet matched to a
 *                            customer, since money received is money received.
 *   Estimated lost           unavailable quantity x the shortage's unit price
 *                            (stored estimate, else the order line's own
 *                            price -- lib/lost-sales/effective-value.ts), by
 *                            the date the shortage was recorded. Current
 *                            (non-SUPERSEDED) shortages only, as on the Lost
 *                            Sales analytics page.
 *   Confirmed lost           LostSaleRecord.estimatedValue, by the date the
 *                            loss was confirmed. A subset of the same demand,
 *                            never added on top of the estimate.
 *
 * Currencies are never combined: lost value is attributed to the currency
 * of the order it was priced from (the order line's price is in that
 * currency), and every series is returned per currency. Demo data is
 * excluded.
 */
import "server-only";
import { prisma } from "@/lib/prisma";
import { bucketDateRange, bucketKeyForDate, bucketLabelForKey, type LostSalesAnalyticsPeriod } from "@/lib/lost-sales/analytics-validation";
import type { EarnedVsLostTotals } from "@/lib/lost-sales/insights";

export type EarnedVsLostPoint = { bucket: string; label: string; dateFrom: string; dateTo: string; invoiced: number; estimatedLost: number; confirmedLost: number };
export type EarnedVsLostSeries = { currency: string; points: EarnedVsLostPoint[]; totals: EarnedVsLostTotals };
export type EarnedVsLostResult = {
  period: LostSalesAnalyticsPeriod;
  dateFrom: string;
  dateTo: string;
  series: EarnedVsLostSeries[];
  /** Shortages with no price at all (neither stored nor on the order line): counted nowhere in money terms. */
  unpricedShortages: number;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

function enumerateBuckets(from: Date, to: Date, period: LostSalesAnalyticsPeriod): string[] {
  const keys: string[] = [];
  const cursor = new Date(from);
  let guard = 0;
  while (cursor <= to && guard++ < 800) {
    const key = bucketKeyForDate(cursor, period);
    if (keys[keys.length - 1] !== key) keys.push(key);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return keys;
}

/** dateFrom/dateTo are inclusive YYYY-MM-DD. */
export async function getEarnedVsLost(params: { dateFrom: string; dateTo: string; period: LostSalesAnalyticsPeriod }): Promise<EarnedVsLostResult> {
  const from = new Date(`${params.dateFrom}T00:00:00.000Z`);
  const toInclusive = new Date(`${params.dateTo}T00:00:00.000Z`);
  const toExclusive = new Date(toInclusive.getTime() + 86_400_000);

  const [invoices, demands, confirmed] = await Promise.all([
    prisma.sapInvoice.findMany({
      where: { isDemo: false, isCancelledOrReversed: false, invoiceDate: { gte: from, lt: toExclusive } },
      select: { invoiceDate: true, currencyCode: true, lines: { select: { lineTotal: true } } },
    }),
    prisma.unfulfilledDemand.findMany({
      where: { isDemo: false, status: { not: "SUPERSEDED" }, createdAt: { gte: from, lt: toExclusive }, unavailableQuantity: { gt: 0 } },
      select: {
        createdAt: true,
        unavailableQuantity: true,
        estimatedUnitPrice: true,
        orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true } },
        order: { select: { currency: true } },
      },
      take: 20_000,
    }),
    prisma.lostSaleRecord.findMany({
      where: { confirmedAt: { gte: from, lt: toExclusive }, unfulfilledDemand: { isDemo: false } },
      select: { confirmedAt: true, estimatedValue: true, unfulfilledDemand: { select: { order: { select: { currency: true } } } } },
      take: 20_000,
    }),
  ]);

  const keys = enumerateBuckets(from, toInclusive, params.period);
  const byCurrency = new Map<string, Map<string, EarnedVsLostPoint>>();
  const pointFor = (currency: string, date: Date) => {
    let map = byCurrency.get(currency);
    if (!map) {
      map = new Map(keys.map((key) => [key, { bucket: key, label: bucketLabelForKey(key, params.period), ...bucketDateRange(key, params.period), invoiced: 0, estimatedLost: 0, confirmedLost: 0 }]));
      byCurrency.set(currency, map);
    }
    return map.get(bucketKeyForDate(date, params.period));
  };

  for (const invoice of invoices) {
    if (!invoice.invoiceDate) continue;
    const point = pointFor(invoice.currencyCode ?? "Unspecified", invoice.invoiceDate);
    if (!point) continue;
    for (const line of invoice.lines) point.invoiced += Number(line.lineTotal ?? 0);
  }

  let unpricedShortages = 0;
  for (const d of demands) {
    // Estimated lost is always the UNAVAILABLE quantity's value (not only the confirmed part), priced the
    // same way as lib/lost-sales/effective-value.ts: the shortage's stored estimate first, else the order line's price.
    const unitPrice = d.estimatedUnitPrice?.toString() ?? d.orderLine?.approvedUnitPrice?.toString() ?? d.orderLine?.customerUnitPrice?.toString() ?? null;
    if (unitPrice === null) {
      unpricedShortages++;
      continue;
    }
    const point = pointFor(d.order.currency ?? "Unspecified", d.createdAt);
    if (point) point.estimatedLost += Number(unitPrice) * Number(d.unavailableQuantity);
  }

  for (const r of confirmed) {
    if (r.estimatedValue === null) continue;
    const point = pointFor(r.unfulfilledDemand.order.currency ?? "Unspecified", r.confirmedAt);
    if (point) point.confirmedLost += Number(r.estimatedValue);
  }

  const series: EarnedVsLostSeries[] = [...byCurrency.entries()]
    .map(([currency, map]) => {
      const points = keys.map((key) => {
        const p = map.get(key)!;
        return { ...p, invoiced: round2(p.invoiced), estimatedLost: round2(p.estimatedLost), confirmedLost: round2(p.confirmedLost) };
      });
      const totals = points.reduce(
        (t, p) => ({ ...t, invoiced: t.invoiced + p.invoiced, estimatedLost: t.estimatedLost + p.estimatedLost, confirmedLost: t.confirmedLost + p.confirmedLost }),
        { currency, invoiced: 0, estimatedLost: 0, confirmedLost: 0 }
      );
      return { currency, points, totals: { ...totals, invoiced: round2(totals.invoiced), estimatedLost: round2(totals.estimatedLost), confirmedLost: round2(totals.confirmedLost) } };
    })
    .sort((a, b) => b.totals.invoiced + b.totals.estimatedLost - (a.totals.invoiced + a.totals.estimatedLost));

  return { period: params.period, dateFrom: params.dateFrom, dateTo: params.dateTo, series, unpricedShortages };
}
