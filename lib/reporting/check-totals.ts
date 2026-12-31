import "server-only";
import { Prisma } from "@prisma/client";
import { getInvoicedRevenueReport } from "@/lib/invoiced-revenue/report";
import { getShortageReport } from "@/lib/lost-sales/shortage-report-queries";
import { OPEN_CLAIM_STATUSES } from "@/lib/metrics/definitions";
import { prisma } from "@/lib/prisma";
import { getOrderStageCounts } from "@/lib/order-queries";
import { waitingOrders } from "@/lib/director/waiting";
import { tripResults } from "@/lib/director/graphs";
import { getProfitabilityReport, resolveProfitPeriod } from "@/lib/profitability/report";
import { getOperationalDashboard } from "@/lib/reporting/operational-dashboard";
import { getOrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";
import { parseReportFilters } from "@/lib/reporting/filters";
import { getSalesPipelineReport } from "@/lib/reporting/sales-pipeline";

/**
 * Milestone 91 -- the report totals next to the same totals added up from the records by a separate, plain SQL query. It
 * only reads. Two different routes to one number: if they disagree, one of them is wrong and the line says so.
 */
export type TotalCheck = { figure: string; report: number; records: number; same: boolean };
export type TotalChecks = { from: string; to: string; checks: TotalCheck[]; /** Orders of the dates entered on another day than their order date. */ enteredLater: number; futureDated: { reference: string; orderDate: string }[] };

const check = (figure: string, report: number, records: number): TotalCheck => ({ figure, report, records, same: Math.abs(report - records) < 0.01 });

export async function checkReportTotals(from: string, to: string, now = new Date()): Promise<TotalChecks> {
  const parsed = parseReportFilters(new URLSearchParams({ dateFrom: from, dateTo: to }));
  if (!parsed.ok) throw new Error(parsed.message);
  const day = Prisma.sql`COALESCE(o."orderDate", (o."createdAt" AT TIME ZONE 'Africa/Harare')::date)`;
  const accepted = Prisma.sql`o."isDemo" = false AND o."source"::text <> 'SAP_INVOICE' AND o."status"::text NOT IN ('DRAFT','AWAITING_ACCEPTANCE','CANCELLED','REJECTED') AND ${day} BETWEEN ${from}::date AND ${to}::date`;
  const one = async (query: Prisma.Sql) => Number((await prisma.$queryRaw<{ n: unknown }[]>(query))[0]?.n ?? 0);

  const [pipeline, trend, shortage, revenue, operational, profit, trips, waiting] = await Promise.all([
    getSalesPipelineReport(parsed.filters),
    getOrderVsInvoiceTrend({ dateFrom: from, dateTo: to, period: "month", currency: "USD" }),
    getShortageReport({ from, to, currency: "USD", customerId: null, productId: null, period: "month" }),
    getInvoicedRevenueReport({ from, to, canSeeCosts: false }),
    getOperationalDashboard("", "ADMINISTRATOR", parsed.filters),
    getProfitabilityReport(resolveProfitPeriod(from, to, now)),
    tripResults(from, to),
    waitingOrders(now),
  ]);
  const steps = await getOrderStageCounts();
  const orders = await one(Prisma.sql`SELECT COUNT(*) AS n FROM "CustomerOrder" o WHERE ${accepted}`);
  const ordered = await one(Prisma.sql`SELECT SUM(l."requestedQuantity" * COALESCE(l."approvedUnitPrice", l."customerUnitPrice")) AS n FROM "OrderLine" l JOIN "CustomerOrder" o ON o."id" = l."orderId" WHERE o."currency" = 'USD' AND ${accepted}`);
  const lost = await one(Prisma.sql`SELECT SUM(d."confirmedLostQuantity" * COALESCE(d."estimatedUnitPrice", l."approvedUnitPrice", l."customerUnitPrice")) AS n FROM "UnfulfilledDemand" d JOIN "OrderLine" l ON l."id" = d."orderLineId" JOIN "CustomerOrder" o ON o."id" = l."orderId" WHERE d."isDemo" = false AND d."status"::text <> 'SUPERSEDED' AND o."comparedAt" IS NOT NULL AND o."currency" = 'USD' AND ${accepted}`);
  const invoiced = await one(Prisma.sql`SELECT SUM(i."total" - i."taxTotal") AS n FROM "SapInvoice" i WHERE i."isDemo" = false AND i."isCancelledOrReversed" = false AND i."source"::text <> 'SALESFLOW_RECORD' AND i."currencyCode" = 'USD' AND i."total" IS NOT NULL AND i."taxTotal" IS NOT NULL AND i."invoiceDate" BETWEEN ${from}::date AND ${to}::date`);
  const claims = await one(Prisma.sql`SELECT COUNT(*) AS n FROM "InvoiceClaim" c WHERE c."isDemo" = false AND c."status"::text IN (${Prisma.join([...OPEN_CLAIM_STATUSES])})`);
  const enteredLater = await one(Prisma.sql`SELECT COUNT(*) AS n FROM "CustomerOrder" o WHERE ${accepted} AND o."orderDate" IS NOT NULL AND o."orderDate" <> (o."createdAt" AT TIME ZONE 'Africa/Harare')::date`);
  const futureDated = await prisma.$queryRaw<{ reference: string; orderDate: string }[]>(Prisma.sql`SELECT o."reference", o."orderDate"::text AS "orderDate" FROM "CustomerOrder" o WHERE o."isDemo" = false AND o."status"::text NOT IN ('CANCELLED','REJECTED') AND o."orderDate" > (${now}::timestamptz AT TIME ZONE 'Africa/Harare')::date ORDER BY 2 LIMIT 20`);

  return {
    from,
    to,
    checks: [
      check("Orders received", pipeline.funnel.ordersReceived, orders),
      check("Value ordered, USD", trend.totals.ordered, ordered),
      check("Lost sales, USD", shortage.totals.lost, lost),
      check("Invoiced sales before VAT, USD", Number(revenue.revenue.find((r) => r.currency === "USD")?.actual.net ?? 0), invoiced),
      check("Open claims now", operational.snapshot.openInvoiceClaims, claims),
      // Both sides come from the app here: the Director's page against the Orders page.
      check("Orders waiting now: Director's page against the Orders page", waiting.orders.length, steps.received + steps.awaitingComparison + steps.readyToDispatch + steps.dispatched),
      // And here: the Director's page and Profitability must show one contribution.
      check("Contribution, USD: Profitability against the Director's page", Number(profit.contribution.contribution), trips.reduce((sum, t) => sum + (t.amount ?? 0), 0)),
    ],
    enteredLater,
    futureDated,
  };
}
