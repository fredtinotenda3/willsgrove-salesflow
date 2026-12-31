import "server-only";
import { contributionSteps } from "@/lib/contribution/core";
import { loadContribution } from "@/lib/contribution/queries";
import { topCustomers, tripResults } from "@/lib/director/graphs";
import { graphPeriod, splitTrips } from "@/lib/director/graphs-core";
import { changeOf, comparisonSpan, rankProblems, waitingByStep, type Change } from "@/lib/director/overview-core";
import { addDays, scopeOf, startOfLocalDay, type DirectorView } from "@/lib/director/period";
import { waitingOrders } from "@/lib/director/waiting";
import { getClaimComposition } from "@/lib/invoice-claims/composition-queries";
import { getInvoicedRevenueReport } from "@/lib/invoiced-revenue/report";
import { suppliedPercent } from "@/lib/lost-sales/shortage-report";
import { getShortageReport } from "@/lib/lost-sales/shortage-report-queries";
import { getWriteOffs } from "@/lib/lost-sales/write-offs";
import { OPEN_CLAIM_STATUSES } from "@/lib/metrics/definitions";
import { ACCEPTED_ORDER, orderDayWhere } from "@/lib/metrics/order-day";
import { prisma } from "@/lib/prisma";
import { loadEconomics } from "@/lib/profitability/queries";
import { getOrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";
import { salesOverTime } from "@/lib/reporting/sales-over-time";
import { listUnsettledAdvances } from "@/lib/trips/queries";

/**
 * Milestone 92 -- the Director page, its print-out and its Excel file: one read, so the three cannot disagree. Every
 * figure comes from the report that owns it (docs/reports/KPI-DEFINITIONS.md). USD; orders in another currency are
 * counted beside it. Callers must have checked the manager role; contribution is read only with `canSeeCosts`.
 */
export type Figure = { key: string; label: string; value: string | null; detail: string; change: Change | null; before: string | null; href: string };

const usd = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

export async function directorOverview(view: DirectorView, anchor: string, now: Date, canSeeCosts: boolean) {
  const p = graphPeriod(view, anchor, now);
  const { dateFrom: from, dateTo: to } = p;
  const before = comparisonSpan(view, from, to, now);
  const lostHref = `/lost-sales/analytics?dateFrom=${from}&dateTo=${to}`;
  // One part that fails is left out and named; the others still show.
  const failed: string[] = [];
  const read = async <T,>(name: string, load: Promise<T>): Promise<T | null> => load.catch((error: unknown) => { console.error(`[director] ${name} failed`, error); failed.push(name); return null; });
  const shortageOf = (a: string, b: string) => getShortageReport({ from: a, to: b, currency: "USD", customerId: null, productId: null, period: "day" });
  const trendOf = (a: string, b: string) => getOrderVsInvoiceTrend({ dateFrom: a, dateTo: b, period: "day", currency: "USD" });
  const netOf = async (a: string, b: string) => {
    const usdRow = (await getInvoicedRevenueReport({ from: a, to: b, canSeeCosts: false })).revenue.find((r) => r.currency === "USD");
    return { net: Number(usdRow?.actual.net ?? 0), invoices: usdRow?.actual.invoices ?? 0, notProven: (usdRow?.unconfirmed.invoices ?? 0) + (usdRow?.recorded.invoices ?? 0) };
  };
  const contributionOf = async (a: string, b: string) => {
    const econ = await loadEconomics({ from: startOfLocalDay(a), to: startOfLocalDay(addDays(b, 1)), includeDemo: false });
    return contributionSteps((await loadContribution(econ.trips.map((t) => t.tripId), { withInvoices: false })).trips);
  };

  const [trend, chartTrend, trendBefore, shortage, chartShortage, shortageBefore, invoiced, invoicedBefore, profit, profitBefore, trips, customers, waiting, cash, claims, openClaims, writeOffs, otherCurrency] = await Promise.all([
    read("orders", trendOf(from, to)),
    read("sales chart", trendOf(p.trendFrom, to)),
    read("earlier orders", trendOf(before.from, before.to)),
    read("lost sales", shortageOf(from, to)),
    read("lost sales chart", shortageOf(p.trendFrom, to)),
    read("earlier lost sales", shortageOf(before.from, before.to)),
    read("invoices", netOf(from, to)),
    read("earlier invoices", netOf(before.from, before.to)),
    canSeeCosts ? read("contribution", contributionOf(from, to)) : null,
    canSeeCosts ? read("earlier contribution", contributionOf(before.from, before.to)) : null,
    canSeeCosts ? read("trips", tripResults(from, to)) : null,
    read("customers", topCustomers(from, to).then((c) => c.slice(0, 6))),
    read("waiting orders", waitingOrders(now)),
    read("trip cash", listUnsettledAdvances(false)),
    read("claims", getClaimComposition({ unresolvedOnly: true, topProducts: 1 })),
    read("open claims", prisma.invoiceClaim.count({ where: { isDemo: false, status: { in: [...OPEN_CLAIM_STATUSES] } } })),
    read("returned goods", getWriteOffs({ includeDemo: false }, false)),
    read("other currencies", prisma.customerOrder.count({ where: { isDemo: false, currency: { not: "USD" }, ...ACCEPTED_ORDER, ...orderDayWhere(from, to) } })),
  ]);

  const byStep = waiting ? waitingByStep(waiting.orders) : null;
  const unfinished = before.running && from === to;
  const compare = (a: number | null, b: number | null, points = false) => changeOf(a, b, { up: "good", points, unfinished });
  const supplied = shortage ? suppliedPercent(shortage.totals.lostPercent) : null;
  const suppliedBefore = shortageBefore ? suppliedPercent(shortageBefore.totals.lostPercent) : null;
  const known = profit && profit.completeTrips > 0 ? Number(profit.contribution) : null;
  const knownBefore = profitBefore && profitBefore.completeTrips > 0 ? Number(profitBefore.contribution) : null;
  const usdOf = (issued: readonly { currency: string; amount: string }[]) => issued.reduce((sum, i) => sum + (i.currency === "USD" ? Number(i.amount) : 0), 0);
  const overdue = cash?.rows.filter((r) => r.overdue) ?? [];
  const cashOut = cash ? cash.rows.reduce((sum, r) => sum + usdOf(r.issued), 0) : null;

  const period: Figure[] = [
    { key: "ordered", label: "Ordered", value: trend ? usd(trend.totals.ordered) : null, detail: trend ? `${plural(trend.totals.orders, "order")}${trend.totals.unpriced ? `, ${plural(trend.totals.unpriced, "line")} without a price` : ""}` : "", change: trend && trendBefore ? compare(trend.totals.ordered, trendBefore.totals.ordered) : null, before: trendBefore ? usd(trendBefore.totals.ordered) : null, href: `/reports/director/orders?from=${from}&to=${to}` },
    { key: "invoiced", label: "Invoiced, before VAT", value: invoiced ? usd(invoiced.net) : null, detail: invoiced ? `${plural(invoiced.invoices, "SAP invoice")}${invoiced.notProven ? `, ${invoiced.notProven} not counted` : ""}` : "", change: invoiced && invoicedBefore ? compare(invoiced.net, invoicedBefore.net) : null, before: invoicedBefore ? usd(invoicedBefore.net) : null, href: `/reports/invoiced-revenue?from=${from}&to=${to}` },
    { key: "supplied", label: "Supplied", value: shortage ? (supplied === null ? "Not known" : `${supplied}%`) : null, detail: shortage ? (shortage.totals.orders === 0 ? "No order compared yet" : `${usd(shortage.totals.lost)} not supplied, on ${plural(shortage.totals.orders, "compared order")}`) : "", change: supplied !== null ? compare(supplied, suppliedBefore, true) : null, before: suppliedBefore === null ? null : `${suppliedBefore}%`, href: lostHref },
    ...(canSeeCosts ? [{ key: "contribution", label: "Contribution", value: profit ? (known === null ? "Not known" : usd(known)) : null, detail: profit ? (profit.trips === 0 ? "No trip left" : `${profit.completeTrips} of ${plural(profit.trips, "trip")} with every cost known${profit.losing ? `, ${profit.losing} at a loss` : ""}`) : "", change: known !== null ? compare(known, knownBefore) : null, before: knownBefore === null ? null : usd(knownBefore), href: `/reports/profitability?from=${from}&to=${to}` }] : []),
  ];
  const position: Figure[] = [
    { key: "waiting", label: "Orders waiting", value: byStep ? String(byStep.count) : null, detail: byStep ? `${usd(byStep.value)}${byStep.unvalued ? ` without ${byStep.unvalued} unpriced or not in USD` : ""}, ${byStep.late} late` : "", change: null, before: null, href: "/reports/director/waiting" },
    { key: "cash", label: "Trip cash not settled", value: cashOut === null ? null : usd(cashOut), detail: cash ? `${plural(cash.rows.length, "trip")}${overdue.length ? `, ${overdue.length} overdue` : ""}` : "", change: null, before: null, href: "/trips" },
  ];

  const tripRows = trips ? splitTrips(trips) : null;
  const problems = rankProblems({
    waiting: waiting?.orders ?? [],
    scope: scopeOf(view, before.running, anchor),
    trips: trips ? { losing: trips.flatMap((t) => (t.amount !== null && t.amount < 0 ? [{ route: t.route, amount: t.amount }] : [])), unknown: trips.filter((t) => t.amount === null).length, href: `/reports/profitability?tab=trips&from=${from}&to=${to}` } : null,
    lost: { amount: shortage?.totals.lost ?? 0, percent: shortage?.totals.lostPercent ?? null, products: shortage?.products.map((x) => ({ name: x.product, lost: x.lost })) ?? [], href: lostHref },
    cash: { overdue: overdue.length, overdueUsd: overdue.reduce((sum, r) => sum + usdOf(r.issued), 0), oldestHours: overdue.length ? Math.max(...overdue.map((r) => r.ageHours ?? 0)) || null : null },
    claims: { count: openClaims ?? 0, valueUsd: Number(claims?.summary.valueByCurrency.find((c) => c.currency === "USD")?.value ?? 0) },
    returnsNotRecorded: writeOffs?.notRecordedLines ?? 0,
  });

  return {
    view, period: p, before, generatedAt: now, canSeeCosts, failed,
    figures: { period, position },
    problems,
    waiting: byStep, waitingTruncated: waiting?.truncated ?? false,
    sales: chartTrend ? salesOverTime(chartTrend, chartShortage) : null,
    trips: tripRows, customers, products: shortage?.products.slice(0, 6) ?? null, lostHref,
    otherCurrencyOrders: otherCurrency ?? 0,
  };
}
export type DirectorOverview = Awaited<ReturnType<typeof directorOverview>>;
