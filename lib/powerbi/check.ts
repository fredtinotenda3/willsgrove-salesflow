import "server-only";
import { tripResults } from "@/lib/director/graphs";
import { waitingOrders } from "@/lib/director/waiting";
import { getInvoicedRevenueReport } from "@/lib/invoiced-revenue/report";
import { getLossReport } from "@/lib/lost-sales/loss-report";
import { prisma } from "@/lib/prisma";
import { parseReportFilters } from "@/lib/reporting/filters";
import { getOrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";
import { getSalesPipelineReport } from "@/lib/reporting/sales-pipeline";
import { getDeliveryReport } from "@/lib/trips/delivery-report";
import { SCHEMA } from "./views";

/** Milestone 98 -- each figure of the reports next to the same figure from the Power BI views. Reads only. USD. */
export type PowerBiCheck = { figure: string; report: number; powerBi: number; same: boolean };

export async function checkPowerBi(from: string, to: string, now = new Date()): Promise<PowerBiCheck[]> {
  const filters = parseReportFilters(new URLSearchParams({ dateFrom: from, dateTo: to }));
  if (!filters.ok) throw new Error(filters.message);
  const scope = { from, to, currency: "USD" as const, customerId: null, productId: null };
  const [pipeline, trend, loss, revenue, deliveries, waiting, trips] = [
    await getSalesPipelineReport(filters.filters),
    await getOrderVsInvoiceTrend({ dateFrom: from, dateTo: to, period: "month", currency: "USD" }),
    await getLossReport(scope, now, false),
    await getInvoicedRevenueReport({ from, to, canSeeCosts: false }),
    await getDeliveryReport({ from, to, routeId: null, vehicleId: null }, now, false, ["deliveries", "trips"]),
    await waitingOrders(now),
    await tripResults(from, to),
  ];
  const failed = [...loss.failed, ...deliveries.failed];
  if (!loss.shortage || !loss.claims || !loss.returns || !loss.credits || !deliveries.deliveries || !deliveries.trips) throw new Error(`A report could not be read: ${failed.join(", ")}.`);

  const one = async (sql: string, period = true) => Number((await prisma.$queryRawUnsafe<{ n: unknown }[]>(sql, ...(period ? [from, to] : [])))[0]?.n ?? 0);
  const during = (day: string) => `${day} BETWEEN $1::date AND $2::date`;
  const lines = `${SCHEMA}.order_lines l JOIN ${SCHEMA}.orders o USING (order_id)`;
  const out: PowerBiCheck[] = [];
  const add = (figure: string, report: number, powerBi: number) => out.push({ figure, report, powerBi, same: Math.abs(report - powerBi) < 0.011 });

  add("Orders received", pipeline.funnel.ordersReceived, await one(`SELECT COUNT(*) AS n FROM ${SCHEMA}.orders WHERE ${during("order_day")}`));
  add("Value ordered", trend.totals.ordered, await one(`SELECT SUM(l.ordered_value) AS n FROM ${lines} WHERE o.currency = 'USD' AND ${during("o.order_day")}`));
  add("Lost sales", loss.shortage.totals.lost, await one(`SELECT SUM(l.not_supplied_value) AS n FROM ${lines} WHERE o.currency = 'USD' AND ${during("o.order_day")}`));
  const usd = revenue.revenue.find((r) => r.currency === "USD");
  add("Invoiced sales before VAT", Number(usd?.actual.net ?? 0), await one(`SELECT SUM(net_value) AS n FROM ${SCHEMA}.sap_invoices WHERE basis = 'ACTUAL' AND currency = 'USD' AND ${during("invoice_day")}`));
  add("Invoices not confirmed", usd?.unconfirmed.invoices ?? 0, await one(`SELECT COUNT(*) AS n FROM ${SCHEMA}.sap_invoices WHERE basis = 'UNCONFIRMED' AND currency = 'USD' AND ${during("invoice_day")}`));
  const claims = `${SCHEMA}.claims WHERE currency = 'USD'`;
  add("Claims raised", loss.claims.raised.claims, await one(`SELECT COUNT(*) AS n FROM ${claims} AND ${during("claim_day")}`));
  add("Value claimed", loss.claims.raised.claimed, await one(`SELECT SUM(claimed_value) AS n FROM ${claims} AND ${during("claim_day")}`));
  add("Claims open now", loss.claims.now.claims, await one(`SELECT COUNT(*) AS n FROM ${claims} AND is_open`, false));
  add("Credit notes", loss.credits.amount, await one(`SELECT SUM(amount) AS n FROM ${SCHEMA}.credit_notes WHERE currency = 'USD' AND ${during("credit_note_day")}`));
  add("Goods that came back, at order price", loss.returns.back, await one(`SELECT SUM(came_back_value) AS n FROM ${SCHEMA}.returned_goods WHERE currency = 'USD' AND ${during("delivered_day")}`));
  const left = `${SCHEMA}.deliveries WHERE ${during("left_day")}`;
  add("Orders that left", deliveries.deliveries.left, await one(`SELECT COUNT(*) AS n FROM ${left}`));
  add("Accepted in full", deliveries.deliveries.full, await one(`SELECT COUNT(*) AS n FROM ${left} AND result = 'Accepted in full'`));
  add("On time", deliveries.deliveries.onTime, await one(`SELECT COUNT(*) AS n FROM ${left} AND on_time`));
  add("Value that left", deliveries.deliveries.value, await one(`SELECT SUM(ROUND(value, 2)) AS n FROM ${left} AND currency = 'USD'`));
  add("Trips that left", trips.length, await one(`SELECT COUNT(*) AS n FROM ${SCHEMA}.trips WHERE ${during("left_day")}`));
  add("Orders waiting now", waiting.orders.length, await one(`SELECT COUNT(*) AS n FROM ${SCHEMA}.orders_waiting`, false));
  add("Value waiting now", Math.round(waiting.orders.reduce((s, o) => s + (o.value ?? 0), 0) * 100) / 100, await one(`SELECT SUM(ROUND(value, 2)) AS n FROM ${SCHEMA}.orders_waiting WHERE currency = 'USD'`, false));
  const contribution = trips.reduce((s, t) => s + (t.amount ?? 0), 0);
  add("Contribution, by trip", contribution, await one(`SELECT SUM(contribution) AS n FROM ${SCHEMA}.trip_results WHERE ${during("trip_day")}`));
  add("Contribution, by order line", contribution, await one(`SELECT SUM(ROUND(t.c, 2)) AS n FROM (SELECT SUM(contribution) AS c FROM ${SCHEMA}.contribution_lines WHERE trip_complete AND ${during("trip_day")} GROUP BY trip_id) t`));
  return out;
}
