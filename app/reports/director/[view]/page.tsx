import type { ReactNode } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChevronLeft, ChevronRight, FileSpreadsheet, Printer } from "lucide-react";
import Sidebar from "@/app/components/sidebar";
import { MostUnavailableChart, TopProductsChart } from "@/components/charts/demand-charts";
import { PipelineChart, TopCustomersChart, TripResultsChart } from "@/components/charts/director-graphs";
import { OrderVsInvoiceChart } from "@/components/charts/order-vs-invoice";
import { getCurrentUser } from "@/lib/auth/current-user";
import { topCustomers, tripResults } from "@/lib/director/graphs";
import { graphPeriod, splitTrips } from "@/lib/director/graphs-core";
import { isDirectorView, resolveDirectorPeriod } from "@/lib/director/period";
import { periodTabs } from "@/lib/director/period-tabs";
import { getOrderStageCounts } from "@/lib/order-queries";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { getOrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";
import { getSupplyShortfall } from "@/lib/reporting/supply-shortfall";
import { mostUnavailable } from "@/lib/reporting/supply-shortfall-core";

/**
 * Milestone 74 -- the Director's brief, as graphs only: what was sold against what was invoiced, where the orders are,
 * what customers could not get, who buys, what they buy, and what each trip earned. The written report behind it stays
 * in the printed brief and the Excel file. Managers only; trip results also need the costs permission, decided here.
 */
export const instant = false;

/** A graph that fails says so and leaves the others standing. */
async function read<T>(name: string, load: Promise<T>): Promise<T | null> {
  try {
    return await load;
  } catch (error) {
    console.error(`[director] ${name} failed`, error);
    return null;
  }
}

function Graph({ title, sub, wide = false, failed, children }: { title: string; sub: string; wide?: boolean; failed: boolean; children: ReactNode }) {
  return (
    <section className={`min-w-0 rounded-xl border border-[#E1E7E2] bg-white p-4 ${wide ? "xl:col-span-2" : ""}`}>
      <h2 className="mb-3 text-sm font-bold text-[#17251E]">{title} <span className="font-normal text-[#5E6B63]">{sub}</span></h2>
      {failed ? <p role="alert" className="py-10 text-center text-sm font-semibold text-red-800">This graph could not be loaded. Reload the page to try again.</p> : children}
    </section>
  );
}

export default async function DirectorViewPage({ params, searchParams }: { params: Promise<{ view: string }>; searchParams: Promise<{ week?: string; date?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const { view } = await params;
  // Old M17C links (daily / week-start / mid-week / week-end) open the new tabs.
  if (view === "daily") redirect("/reports/director");
  if (view === "week-start" || view === "mid-week" || view === "week-end") redirect("/reports/director/week");
  if (!isDirectorView(view)) notFound();
  const sp = await searchParams;
  const now = new Date();
  const { anchor } = resolveDirectorPeriod(view, sp.week ?? sp.date ?? null, now);
  const actor = await loadPriceActor(user.id);
  const canSeeCosts = actor !== null && actor.status === "ACTIVE" && hasPricePermission(actor);

  const p = graphPeriod(view, anchor, now);
  const { dateFrom, dateTo } = p;
  const [trend, stages, supply, customers, trips] = await Promise.all([
    read("ordered against invoiced", getOrderVsInvoiceTrend({ dateFrom: p.trendFrom, dateTo, period: "day", currency: "USD" })),
    read("open orders", getOrderStageCounts()),
    read("products", getSupplyShortfall({ dateFrom, dateTo })),
    read("customers", topCustomers(dateFrom, dateTo)),
    canSeeCosts ? read("trips", tripResults(dateFrom, dateTo)) : Promise.resolve([]),
  ]);
  const products = (supply?.rows ?? []).filter((r) => r.currency === "USD" && r.orderedValue > 0).sort((a, b) => b.orderedValue - a.orderedValue).slice(0, 8).map((r) => ({ key: r.key, name: r.description, unit: r.unit, quantity: r.orderedQty, value: r.orderedValue }));

  const arrow = "flex h-8 w-8 items-center justify-center rounded-md border border-[#D5DDD6] bg-white text-[#17251E] hover:bg-[#F1F6F2]";
  const file = "inline-flex h-8 items-center gap-1.5 rounded-md border border-[#D5DDD6] bg-white px-2.5 text-xs font-semibold text-[#3D4A42] hover:bg-[#F1F6F2]";
  const query = `week=${anchor}`;
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[#E8EBE6] bg-white px-4 py-3 sm:px-6">
          <h1 className="mr-auto max-md:min-h-10 max-md:pl-14 max-md:pt-2 text-lg font-bold text-[#17251E]">Director&apos;s brief</h1>
          <nav aria-label="Period" className="flex flex-wrap items-center gap-1.5">
            {periodTabs(view, view === "week" || view === "month" ? anchor : dateFrom, now).map((t) => (
              <Link key={t.key} href={t.href} aria-current={t.active ? "page" : undefined} className={`flex h-8 items-center rounded-md px-3 text-xs font-semibold ${t.active ? "bg-[#173D2E] text-white" : "bg-[#EEF2EE] text-[#3D4A42] hover:bg-[#E1E9E2]"}`}>{t.label}</Link>
            ))}
            <Link href={p.previousHref} aria-label="Earlier" className={`ml-2 ${arrow}`}><ChevronLeft size={16} aria-hidden /></Link>
            <span className="min-w-32 text-center text-xs font-bold text-[#17251E]">{p.label}</span>
            {p.nextHref ? <Link href={p.nextHref} aria-label="Later" className={arrow}><ChevronRight size={16} aria-hidden /></Link> : <span aria-hidden className={`${arrow} opacity-35`}><ChevronRight size={16} /></span>}
          </nav>
          <div className="flex gap-1.5">
            <Link href={`/reports/director/${view}/brief?${query}`} className={file}><Printer size={13} aria-hidden /> Print</Link>
            <a href={`/api/reports/director/${view}/export?${query}`} className={file}><FileSpreadsheet size={13} aria-hidden /> Excel</a>
          </div>
        </header>
        <div className="grid gap-4 p-4 sm:px-6 xl:grid-cols-2">
          <Graph title="Ordered against invoiced" sub={`${p.trendLabel}, before VAT, USD`} wide failed={trend === null}>{trend ? <OrderVsInvoiceChart trend={trend} height={230} /> : null}</Graph>
          <Graph title="Where the open orders are" sub="right now" failed={stages === null}>
            {stages ? <PipelineChart steps={[
              { name: "Received", count: stages.received, href: "/orders?view=RECEIVED" },
              { name: "To compare", count: stages.awaitingComparison, href: "/invoicing" },
              { name: "Ready to dispatch", count: stages.readyToDispatch, href: "/orders?view=READY_TO_DISPATCH" },
              { name: "Out for delivery", count: stages.dispatched, href: "/trips" },
            ]} /> : null}
          </Graph>
          <Graph title="Most unavailable products" sub="share of what was asked for" failed={supply === null}><MostUnavailableChart rows={mostUnavailable(supply?.rows ?? [], [])} showMoney /></Graph>
          <Graph title="Best customers" sub="value ordered, before VAT" failed={customers === null}><TopCustomersChart rows={customers ?? []} /></Graph>
          <Graph title="Most ordered products" sub="value ordered, before VAT" failed={supply === null}><TopProductsChart rows={products} showMoney /></Graph>
          {canSeeCosts ? <Graph title="What each trip earned" sub="sales less goods and trip cost, lowest first" wide failed={trips === null}><TripResultsChart trips={splitTrips(trips ?? [])} /></Graph> : null}
        </div>
      </main>
    </div>
  );
}
