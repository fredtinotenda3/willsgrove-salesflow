import { Trail } from "@/components/system/trail";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth/current-user";
import { type ActionQueueItem, type ActionQueueSeverity } from "@/lib/reporting/operational-dashboard";
import { getDecisionDashboard, type DashboardKpi } from "@/lib/reporting/decision-dashboard";
import { EarnedVsLostChart } from "@/components/charts/earned-vs-lost";
import { ChartInsight } from "@/components/charts/chart-insight";
import { getEarnedVsLost } from "@/lib/reporting/earned-vs-lost";
import { earnedVsLostInsight } from "@/lib/lost-sales/insights";
import { listOrders } from "@/lib/order-queries";
import { getEffectiveOrderStatus, formatOrderDate, formatOrderAmountWithEstimate, initialsFor, avatarColorFor } from "@/lib/order-display";
import type { ReportFilters } from "@/lib/reporting/types";
import Sidebar from "./components/sidebar";
import { getInsight } from "@/lib/insights/queries";
import { parseInsightFilters } from "@/lib/insights/filters";
import { Bridge, TopShort } from "./insights/charts";
import { CardTabs } from "@/components/money/card-tabs";
import PortalOrdersAlert from "./components/portal-orders-alert";
import { getSupplyShortfall, harareWindow, harareWindowBefore } from "@/lib/reporting/supply-shortfall";
import { mostUnavailable } from "@/lib/reporting/supply-shortfall-core";
import { getOrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";
import { OrderVsInvoiceChart } from "@/components/charts/order-vs-invoice";
import { getOrderStageCounts } from "@/lib/order-queries";
import { Button } from "@/components/ui/button";
import { MostUnavailableChart, OrdersByDayChart, TopProductsChart } from "@/components/charts/demand-charts";
import { getOrdersByDay } from "@/lib/reporting/orders-by-day";
import { ordersToFix } from "@/lib/orders-to-fix";
import { OrdersToFix } from "./components/orders-to-fix";

import { Search, Plus, ShoppingCart, Clock3, Truck, MoreHorizontal, ChevronDown, ArrowRight, AlertTriangle, AlertCircle, CheckCircle2, TrendingUp, TrendingDown, Minus, Receipt, Wallet, PackageCheck, Trash2 } from "lucide-react";
import { formatCurrencyAmount } from "@/lib/format/currency";

// Cache Components (next.config.ts: cacheComponents: true) can't prerender
// a request-time auth + DB read into the static shell -- this page reads
// the session and live order/report data directly (not through an API
// route), so it needs the request every time. Restructuring behind a
// <Suspense> boundary per Next's recommended pattern is deferred for this
// milestone; `instant = false` is Next's own documented escape hatch for
// migrating one route at a time (see docs: authentication-with-cache-components).
export const instant = false;

/**
 * Final completion phase, section 3 ("genuine decision-support
 * dashboard"): every number and list on this page is real, non-demo data
 * from the shared M11 reporting layer, composed by
 * lib/reporting/decision-dashboard.ts -- no hardcoded pipeline counts,
 * fake activity feed, fabricated order rows, or invented targets.
 *
 * KPI section is now the dashboard's own 5-9 curated KPIs (one per named
 * business area: sales/orders, picking/fulfilment+availability,
 * dispatch/delivery, financial exposure, claims, lost sales), each with
 * a real period-over-period comparison where the underlying figure is a
 * genuine period flow, or an honest "current position" label where it
 * is a whole-business running total instead -- see
 * decision-dashboard.ts's own module comment for why those two are never
 * blended into one fabricated delta.
 */
const KPI_ICONS: Record<string, { icon: typeof ShoppingCart; color: string }> = {
  ordersReceived: { icon: ShoppingCart, color: "text-blue-600" },
  suppliedRate: { icon: PackageCheck, color: "text-indigo-600" },
  ordersAwaitingComparison: { icon: Clock3, color: "text-amber-600" },
  deliveryAcceptanceRate: { icon: Truck, color: "text-green-600" },
  openInvoiceClaims: { icon: Receipt, color: "text-rose-600" },
  claimsFinancialExposure: { icon: Wallet, color: "text-orange-600" },
  estimatedLostSalesValue: { icon: TrendingDown, color: "text-red-600" },
  returnedGoodsLostSalesValue: { icon: Trash2, color: "text-red-600" },
};

function ComparisonLine({ comparison }: { comparison: DashboardKpi["comparison"] }) {
  if (comparison.kind === "pointInTime") {
    return (
      <span className="inline-flex items-center rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-semibold text-gray-500">
        {comparison.asOfLabel}
      </span>
    );
  }

  const delta = comparison.deltaPercent;
  const DeltaIcon = delta === null ? Minus : delta > 0 ? TrendingUp : delta < 0 ? TrendingDown : Minus;
  const deltaColor = delta === null || delta === 0 ? "text-gray-500" : delta > 0 ? "text-emerald-600" : "text-rose-600";

  return (
    <span className="inline-flex items-center gap-2">
      <span className={`inline-flex items-center gap-0.5 font-semibold ${deltaColor}`}>
        <DeltaIcon size={12} />
        {delta === null ? "n/a" : `${Math.abs(delta)}%`}
      </span>
      <span className="text-gray-500">{comparison.periodLabel}</span>
    </span>
  );
}

function KpiCard({ kpi }: { kpi: DashboardKpi }) {
  const config = KPI_ICONS[kpi.id] ?? { icon: ShoppingCart, color: "text-gray-500" };
  const Icon = config.icon;

  return (
    <Link
      href={kpi.drillDown.href}
      title={kpi.definition}
      className="flex min-w-0 flex-col gap-0.5 bg-white px-4 py-2 transition hover:bg-[#F7FAF4]"
    >
      <span className="flex items-center gap-1.5 text-[11px] font-medium text-[#5E6B63]">
        <Icon size={13} className={`shrink-0 ${config.color}`} aria-hidden /> {kpi.label}
      </span>
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-xl font-bold tabular-nums text-[#17251E]">{kpi.value}</span>
        <span className="text-[10px]"><ComparisonLine comparison={kpi.comparison} /></span>
      </span>
      {kpi.currencyBreakdown && kpi.currencyBreakdown.length > 1 && (
        <span className="text-[10px] text-gray-500">{kpi.currencyBreakdown.map((b) => formatCurrencyAmount(b.currencyCode, b.amount)).join(" · ")}</span>
      )}
    </Link>
  );
}

// M65: the same steps, counted the same way, as the cards on the Orders page. Each order is in exactly one.
const PIPELINE_STAGES: { key: "received" | "awaitingComparison" | "readyToDispatch" | "dispatched" | "delivered"; name: string; color: string }[] = [
  { key: "received", name: "1. Received", color: "bg-blue-500" },
  { key: "awaitingComparison", name: "2. To compare", color: "bg-purple-500" },
  { key: "readyToDispatch", name: "3. Ready to dispatch", color: "bg-emerald-500" },
  { key: "dispatched", name: "4. Out for delivery", color: "bg-orange-500" },
  { key: "delivered", name: "5. Delivered", color: "bg-green-600" },
];

const SEVERITY_STYLES: Record<ActionQueueSeverity, { icon: typeof AlertTriangle; color: string }> = {
  urgent: { icon: AlertTriangle, color: "bg-red-50 text-red-600" },
  attention: { icon: AlertCircle, color: "bg-amber-50 text-amber-600" },
  info: { icon: CheckCircle2, color: "bg-gray-100 text-gray-500" },
};

function formatAsOf(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString("en-GB", { timeZone: "Africa/Harare", hour: "2-digit", minute: "2-digit" });
}

function SectionHeading({
  title,
  description,
  action,
  actionHref,
}: {
  title: string;
  description: string;
  action?: string;
  actionHref?: string;
}) {
  return (
    <div className="mb-3 flex items-center justify-between gap-4">
      <div>
        <h2 className="text-[15px] font-bold text-[#17251E]">
          {title}
        </h2>

        <p className="mt-1 text-xs text-gray-500">
          {description}
        </p>
      </div>

      {action && actionHref && (
        <Link href={actionHref} className="flex items-center gap-1.5 text-xs font-semibold text-[#28583F] transition hover:text-[#173D2E]">
          {action}
          <ArrowRight size={14} />
        </Link>
      )}
    </div>
  );
}

// Earned vs lost window per period toggle: 30 days by day, 12 weeks by week, 6 months by month.
function earnedVsLostWindow(period: "day" | "week" | "month"): { dateFrom: string; dateTo: string } {
  const end = new Date(`${harareWindow(1).dateTo}T00:00:00Z`);
  const start = new Date(end);
  if (period === "day") start.setUTCDate(start.getUTCDate() - 29);
  else if (period === "week") start.setUTCDate(start.getUTCDate() - 83);
  else start.setUTCMonth(start.getUTCMonth() - 5, 1);
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { dateFrom: iso(start), dateTo: iso(end) };
}

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Real auth enforcement, not just proxy.ts's optimistic cookie check --
  // this component reads live order/report data directly, with no route
  // handler in between to re-check authorization, so the check has to
  // live here.
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  // The operational dashboard is a right-now snapshot (spec section 3),
  // not date-range filtered -- only `includeDemo` applies, same as every
  // other M11 view's default.
  const filters: ReportFilters = {
    dateFrom: null,
    dateTo: null,
    customerId: null,
    productId: null,
    salespersonId: null,
    orderStatus: null,
    quotationStatus: null,
    fulfilmentStatus: null,
    claimStatus: null,
    communicationStatus: null,
    includeDemo: false,
    currency: null,
    lostSalesReason: null,
    unfulfilledDemandStatus: null,
    lostSaleSource: null,
    productCategory: null,
    productSearch: null,
    sapItemCode: null,
    decisionCategory: null,
    priority: null,
    recommendationStatus: null,
  };

  const rawPeriod = (await searchParams).period;
  const earnedPeriod: "day" | "week" | "month" = rawPeriod === "week" || rawPeriod === "month" ? rawPeriod : "day";
  const canSeeMoney = user.role === "SALES_MANAGER" || user.role === "ADMINISTRATOR";

  const [dashboard, recentOrders, earnedVsLost, supply, stageCounts, ordersByDay, toFix, insight, supplyBefore, trend] = await Promise.all([
    getDecisionDashboard(user.id, user.role, filters),
    listOrders({ search: "", status: null, includeDemo: false, page: 1, pageSize: 5 }),
    // Money figures follow the dashboard's existing rule: management roles only.
    canSeeMoney ? getEarnedVsLost({ ...earnedVsLostWindow(earnedPeriod), period: earnedPeriod }) : Promise.resolve(null),
    getSupplyShortfall(harareWindow(30)),
    getOrderStageCounts(),
    canSeeMoney ? getOrdersByDay(14) : Promise.resolve([]),
    ordersToFix().catch((error) => {
      console.error("Orders to fix failed:", error);
      return null;
    }),
    // M59: last 30 days, USD, selling figures only. A failure here must not take the dashboard down.
    canSeeMoney
      ? getInsight(parseInsightFilters(() => null), { includeCosts: false }).catch((error) => {
          console.error("Dashboard order-vs-invoice section failed:", error);
          return null;
        })
      : Promise.resolve(null),
    // M68: the 30 days before, so a product's share can be compared; and ordered against invoiced over time.
    getSupplyShortfall(harareWindowBefore(30)).catch((error) => {
      console.error("Dashboard earlier shortfall failed:", error);
      return null;
    }),
    canSeeMoney
      ? getOrderVsInvoiceTrend({ ...earnedVsLostWindow(earnedPeriod), period: earnedPeriod, currency: "USD" }).catch((error) => {
          console.error("Dashboard order-vs-invoice trend failed:", error);
          return null;
        })
      : Promise.resolve(null),
  ]);
  const unavailable = mostUnavailable(supply.rows, supplyBefore?.rows ?? []);

  // Role-based access (spec section 3 / lib/reporting/access.ts's own
  // documented two-tier precedent): every authenticated role sees the
  // operational KPIs; the two KPIs that are literally a money exposure
  // figure are visible only to SALES_MANAGER/ADMINISTRATOR. This is a
  // UX/relevance filter on this specific dashboard, not this app's actual
  // authorization boundary for that data -- each underlying report
  // page/route enforces its own access independently (see that file's
  // comment for why).
  const isManagement = user.role === "SALES_MANAGER" || user.role === "ADMINISTRATOR";
  const visibleKpis: DashboardKpi[] = dashboard.kpis.filter((kpi) => (kpi.visibility === "all" || isManagement));
  // M67: only products that really were short. Before, every ordered product was listed, with zeros, after a reset.
  const lost = supply.rows.filter((row) => row.shortQty > 0);
  const demand = supply.rows
    .filter((row) => row.currency === "USD" && row.orderedValue > 0)
    .sort((a, b) => b.orderedValue - a.orderedValue)
    .slice(0, 8)
    .map((row) => ({ key: row.key, name: row.description, unit: row.unit, quantity: row.orderedQty, value: row.orderedValue }));
  // M89: only what is really waiting. Eight rows of zeros hid the one that was not.
  const waiting = dashboard.exceptions.filter((item) => item.count > 0);
  const periods = (
    <div className="mb-3 flex gap-1" role="group" aria-label="Period">
      {(["day", "week", "month"] as const).map((p) => (
        <Link key={p} href={p === "day" ? "/" : `/?period=${p}`} scroll={false} aria-current={earnedPeriod === p ? "true" : undefined} className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${earnedPeriod === p ? "bg-[#173D2E] text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>
          {p === "day" ? "Daily" : p === "week" ? "Weekly" : "Monthly"}
        </Link>
      ))}
    </div>
  );
  const note = (text: string) => <p className="mb-3 text-xs text-[#5E6B63]">{text}</p>;
  const salesTabs = [
    ...(trend ? [{ key: "invoiced", label: "Ordered and invoiced", content: <>{note(`By the date on the order, USD before VAT.${trend.unproven > 0 ? ` ${trend.unproven} imported invoice(s) do not show whether they include VAT.` : ""}`)}{periods}<OrderVsInvoiceChart trend={trend} /></> }] : []),
    ...(earnedVsLost && earnedVsLost.series.length > 0
      ? [{ key: "lost", label: "Got and lost", content: <>{note("By the date on the order: what SAP invoiced for it, and what could not be supplied")}{periods}<EarnedVsLostChart series={earnedVsLost.series} height={200} /><ChartInsight insight={earnedVsLostInsight(earnedVsLost.series.map((x) => x.totals))} /></> }]
      : []),
    ...(canSeeMoney ? [{ key: "taken", label: "Orders taken", content: <>{note("Value of the orders by order date, last 14 days, USD before VAT")}<OrdersByDayChart days={ordersByDay} /></> }] : []),
  ];
  const pipelineMax = Math.max(1, ...PIPELINE_STAGES.map((stage) => stageCounts[stage.key]));

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />

      <main className="min-h-screen md:pl-[260px]">

        {/* Top navigation */}
        <header className="sticky top-0 z-30 flex h-[76px] items-center justify-between border-b border-[#E8EBE6] bg-white pl-20 pr-4 md:px-8">

          <div>
            <Trail parts={["Overview", "Dashboard"]} />

            <h2 className="mt-1 text-lg font-bold text-[#17251E]">
              Sales Dashboard
            </h2>
          </div>

          <div className="flex items-center gap-5">

            <Link href="/search" aria-label="Search orders, customers, products and trips" title="Search" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
              <Search size={19} />
            </Link>

            <div className="h-8 w-px bg-gray-200" />

            <Button type="button" variant="ghost" className="h-auto gap-2 px-2 py-1 font-normal">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#D7F36B] text-xs font-bold text-[#173D2E]">
                {initialsFor(user.name ?? user.email)}
              </div>

              <div className="hidden text-left sm:block">
                <p className="text-xs font-semibold text-gray-800">
                  {user.name ?? user.email}
                </p>

                <p className="text-[10px] text-gray-500">
                  {user.role}
                </p>
              </div>

              <ChevronDown size={14} className="text-gray-500" />
            </Button>

          </div>

        </header>

        {/* Dashboard content */}
        <div className="space-y-4 p-4 lg:p-6">

          <PortalOrdersAlert count={stageCounts.awaitingAcceptance} />

          {/* Welcome section */}
          <section className="flex items-center justify-between gap-5">

            <h1 className="text-lg font-bold text-[#17251E]">
              Today&apos;s operations <span className="ml-2 text-xs font-normal text-gray-500">updated {formatAsOf(dashboard.asOf)}</span>
            </h1>

            {/* Real-world bug fix: a plain <a>, not next/link's <Link>,
                so this always forces a full browser navigation -- see
                app/orders/new/page.tsx's comment above its createdOrder
                state for the full root-cause writeup (Next's client
                Router Cache was reusing that page's stale "Order
                Received" screen on soft navigation back to it). */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- deliberate: a full navigation is the fix, see the comment above */}
            <a
              href="/orders/new"
              className="flex items-center gap-2 rounded-lg bg-[#173D2E] px-3 py-2 text-xs font-semibold text-white transition hover:bg-[#24543F]"
            >
              <Plus size={16} />
              Create New Order
            </a>

          </section>

          {/* KPI cards: real, period-compared or point-in-time figures only --
              no fabricated targets, no metric shown merely because it exists. */}
          <section>
            <div title={`${dashboard.dateFrom} to ${dashboard.dateTo}`} className="grid grid-cols-2 overflow-hidden rounded-xl border border-[#E8EBE6] bg-white *:shadow-[0_0_0_0.5px_#E8EBE6] lg:grid-cols-4">
              {visibleKpis.map((kpi) => (
                <KpiCard key={kpi.id} kpi={kpi} />
              ))}
            </div>
          </section>

          {toFix && toFix.total > 0 ? <OrdersToFix total={toFix.total} orders={toFix.orders} /> : null}

          {/* M89: the money first, then two cards that each answer one question. Nothing is shown twice. */}
          {insight && insight.orders.length > 0 ? (
            <section aria-labelledby="order-invoice" className="rounded-xl border border-[#E8EBE6] bg-white p-5">
              <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="order-invoice" className="text-sm font-bold text-[#17251E]">Order vs invoice <span className="font-normal text-[#5E6B63]">{insight.orders.length} order{insight.orders.length === 1 ? "" : "s"} invoiced in the last 30 days, USD before VAT{insight.summary.fulfilmentPercent === null ? "" : `, ${insight.summary.fulfilmentPercent}% supplied`}</span></h2>
                <Link href="/insights" className="text-xs font-semibold text-[#28583F] hover:underline">Every product and order</Link>
              </div>
              <div className="grid gap-x-10 gap-y-6 xl:grid-cols-[1.5fr_1fr]">
                <Bridge summary={insight.summary} currency="USD" />
                <div className="xl:border-l xl:border-[#EEF1EE] xl:pl-10">
                  <h3 className="mb-3 text-xs font-bold text-[#17251E]">Biggest short supply</h3>
                  <TopShort summary={insight.summary} currency="USD" />
                  <Link href="/lost-sales?short=1" className="mt-3 inline-block text-xs font-semibold text-[#28583F] hover:underline">All lost sales</Link>
                </div>
              </div>
            </section>
          ) : lost.length === 0 ? (
            <p className="rounded-xl border border-[#E8EBE6] bg-white px-5 py-3 text-xs text-[#5E6B63]">
              <span className="font-semibold text-[#17251E]">No lost sales in the last 30 days.</span> A lost sale is counted only when an order is compared with its SAP invoice.
              {stageCounts.received + stageCounts.awaitingComparison > 0 ? <> {stageCounts.received + stageCounts.awaitingComparison} orders are not compared yet: <Link href={stageCounts.awaitingComparison > 0 ? "/invoicing" : "/orders?view=RECEIVED"} className="font-semibold text-[#28583F] hover:underline">open them</Link>.</> : null}
            </p>
          ) : null}

          <section className="grid gap-4 *:min-w-0 xl:grid-cols-[1.5fr_1fr]">
            {salesTabs.length > 0 ? <CardTabs title="Sales over time" tabs={salesTabs} /> : null}
            {/* Order pipeline */}
            <div className="rounded-xl border border-[#E8EBE6] bg-white p-5">

              <SectionHeading
                title="Orders by step"
                description="Each order is in one step only"
                action="View all orders"
                actionHref="/orders"
              />

              <div className="space-y-2.5">

                {PIPELINE_STAGES.map((stage) => {
                  const count = stageCounts[stage.key];
                  const width = count === 0 ? "0" : `${Math.max(2, Math.round((count / pipelineMax) * 100))}%`;

                  return (
                    <div key={stage.name}>

                      <div className="mb-1 flex items-center justify-between">

                        <p className="text-xs font-medium text-gray-600">
                          {stage.name}
                        </p>

                        <p className="text-xs font-bold text-[#17251E]">
                          {count}
                        </p>

                      </div>

                      <div className="h-2 overflow-hidden rounded-full bg-gray-100">

                        <div
                          className={`h-full rounded-full ${stage.color}`}
                          style={{ width }}
                        />

                      </div>

                    </div>
                  );
                })}

              </div>

              <div className="mt-3 flex items-center justify-end border-t border-gray-100 pt-3">

                <Link href="/reports/pipeline" className="text-xs font-semibold text-[#173D2E] hover:text-[#28583F]">
                  Full pipeline report →
                </Link>

              </div>

            </div>
          </section>

          <section className="grid gap-4 *:min-w-0 xl:grid-cols-[1.5fr_1fr]">
            <CardTabs
              title="Products, last 30 days"
              tabs={[
                { key: "unavailable", label: "Most unavailable", content: <><p className="mb-3 text-xs text-[#5E6B63]">Share of what was asked for that could not be supplied</p><MostUnavailableChart rows={unavailable} showMoney={canSeeMoney} /></> },
                { key: "ordered", label: "Most ordered", content: <><p className="mb-3 text-xs text-[#5E6B63]">By value: what to have in stock</p><TopProductsChart rows={demand} showMoney={canSeeMoney} /></> },
              ]}
            />
            {/* Exceptions & priorities */}
            <div className="rounded-xl border border-[#E8EBE6] bg-white p-5">

              <SectionHeading
                title="Needs attention"
                description="Each opens the records behind it"
                action="Reports"
                actionHref="/reports"
              />

              <div className="space-y-1.5">

                {waiting.length === 0 ? <p className="flex items-center gap-2 py-2 text-xs text-[#1F7A4D]"><CheckCircle2 size={16} aria-hidden /> Nothing is waiting.</p> : null}
                {waiting.map((item: ActionQueueItem) => {
                  const { icon: Icon, color } = SEVERITY_STYLES[item.severity];

                  return (
                    <Link
                      key={item.label}
                      href={item.drillDown.href}
                      className="flex gap-3 rounded-lg -mx-2 px-2 py-1 transition hover:bg-gray-50"
                    >

                      <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${color}`}>
                        <Icon size={17} />
                      </div>

                      <div className="min-w-0 flex-1">

                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-gray-800">
                            {item.label}
                          </p>

                          <p className="text-xs font-bold text-[#17251E]">
                            {item.count}
                          </p>
                        </div>

                        <p className="text-[11px] text-gray-500">
                          {item.drillDown.label}
                        </p>

                      </div>

                    </Link>
                  );
                })}

              </div>

            </div>
          </section>

          {/* Recent orders */}
          <section className="rounded-xl border border-[#E8EBE6] bg-white">

            <div className="flex items-center justify-between px-4 py-2.5">

              <div>
                <h2 className="text-[15px] font-bold text-[#17251E]">
                  Recent Orders
                </h2>

                <p className="mt-1 text-xs text-gray-500">
                  The 5 most recently received customer orders
                </p>
              </div>

              <div className="flex items-center gap-3">

                <Link
                  href="/orders"
                  className="flex items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-xs font-medium text-gray-600 hover:bg-gray-50"
                >
                  <MoreHorizontal size={15} />
                  All orders
                </Link>

              </div>

            </div>

            <div className="overflow-x-auto">

              <table className="w-full text-left">

                <thead>
                  <tr className="border-y border-gray-100 bg-gray-50/70">

                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                      Order Reference
                    </th>

                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                      Customer
                    </th>

                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                      Order Date
                    </th>

                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                      Requested Delivery
                    </th>

                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                      Amount
                    </th>

                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                      Status
                    </th>

                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                    </th>

                  </tr>
                </thead>

                <tbody>

                  {recentOrders.orders.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-6 py-10 text-center text-xs text-gray-500">
                        No orders recorded yet.
                      </td>
                    </tr>
                  )}

                  {recentOrders.orders.map((order: (typeof recentOrders.orders)[number]) => {
                    const customerName = order.customer?.name ?? "Unknown customer";
                    // Final completion phase, section 7: same derived
                    // Departed/Delivered label as /orders and the order
                    // detail page, not the raw status -- this dashboard
                    // is exactly the "stuck at Ready for Invoice" surface
                    // the directive named.
                    const { label: statusLabel, style: statusStyle } = getEffectiveOrderStatus({
                      status: order.status,
                      dispatchStatuses: order.dispatchStatuses,
                      invoiceState: order.invoiceState,
                      completed: order.completed,
                    });

                    return (
                      <tr
                        key={order.id}
                        className="border-b border-gray-50 transition hover:bg-gray-50/70"
                      >

                        <td className="px-6 py-4">
                          <Link href={`/orders/${order.id}`} className="text-xs font-semibold text-[#28583F] hover:text-[#173D2E]">
                            {order.reference}
                          </Link>
                        </td>

                        <td className="px-6 py-4">

                          <div className="flex items-center gap-3">

                            <div className={`flex h-8 w-8 items-center justify-center rounded-lg text-[10px] font-bold ${avatarColorFor(customerName)}`}>
                              {initialsFor(customerName)}
                            </div>

                            <p className="whitespace-nowrap text-xs font-medium text-gray-700">
                              {customerName}
                            </p>

                          </div>

                        </td>

                        <td className="whitespace-nowrap px-6 py-4 text-xs text-gray-500">
                          {formatOrderDate(order.orderDate)}
                        </td>

                        <td className="whitespace-nowrap px-6 py-4 text-xs text-gray-500">
                          {formatOrderDate(order.requestedDeliveryDate)}
                        </td>

                        <td className="whitespace-nowrap px-6 py-4 text-xs font-semibold text-gray-700">
                          {/* Real-world fix: this already receives estimatedTotal/
                              estimatedTotalIsPartial from listOrders (same query the
                              Orders list page uses) but was still calling plain
                              formatOrderAmount, so it showed "Pending pricing" even
                              when every line had a price -- same bug, same fix, as
                              the Orders list column and the order detail page's
                              Order Total card. */}
                          {(() => {
                            const amount = formatOrderAmountWithEstimate(
                              order.total,
                              order.estimatedTotal,
                              order.estimatedTotalIsPartial,
                              order.currency
                            );
                            return (
                              <span
                                className={amount.isEstimate ? "font-medium text-amber-700" : undefined}
                                title={
                                  amount.isEstimate
                                    ? amount.isPartialEstimate
                                      ? "Estimated from the lines that have a price so far -- not every line is priced yet, and not the approved total."
                                      : "Estimated from each line's price at order entry -- not yet the approved total."
                                    : undefined
                                }
                              >
                                {amount.text}
                              </span>
                            );
                          })()}
                        </td>

                        <td className="px-6 py-4">

                          <span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-[10px] font-semibold ${statusStyle}`}>
                            {statusLabel}
                          </span>

                        </td>

                        <td className="px-6 py-4">

                          <Link href={`/orders/${order.id}`} className="text-gray-500 transition hover:text-gray-700">
                            <MoreHorizontal size={17} />
                          </Link>

                        </td>

                      </tr>
                    );
                  })}

                </tbody>

              </table>

            </div>

            <div className="flex items-center justify-between px-6 py-4">

              <p className="text-[11px] text-gray-500">
                Showing {recentOrders.orders.length} of {recentOrders.pagination.totalItems} orders
              </p>

              <Link href="/orders" className="text-xs font-semibold text-[#28583F] hover:text-[#173D2E]">
                View all orders →
              </Link>

            </div>

          </section>

          {/* Footer */}
          <footer className="flex items-center justify-between pb-2 text-[10px] text-gray-500">

            <p>
              Willsgrove SalesFlow © 2026
            </p>

            <p>
              Sales Operations Platform · Harare
            </p>

          </footer>

        </div>

      </main>
    </div>
  );
}
