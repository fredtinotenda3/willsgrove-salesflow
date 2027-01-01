import type { ReactNode } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, ChevronLeft, ChevronRight, FileSpreadsheet } from "lucide-react";
import Sidebar from "@/app/components/sidebar";
import { PrintButton } from "@/app/reports/management/pack/print-button";
import { RankedBars, TripResultsChart } from "@/components/charts/director-graphs";
import { COLOURS } from "@/components/charts/echarts/theme";
import { SalesOverTimeChart } from "@/components/charts/sales-over-time";
import { WaitingOrdersChart } from "@/components/charts/waiting-orders";
import { getCurrentUser } from "@/lib/auth/current-user";
import { directorOverview, type Figure } from "@/lib/director/overview";
import type { Problem } from "@/lib/director/overview-core";
import { isDirectorView, resolveDirectorPeriod } from "@/lib/director/period";
import { periodTabs } from "@/lib/director/period-tabs";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { bucketDateRange } from "@/lib/lost-sales/analytics-validation";

/**
 * Milestone 92 -- the Director's page, meant to be read in two minutes from the top: six figures, what needs a decision,
 * where orders are waiting, then what was sold, what trips earned, who buys and what could not be supplied. Every part
 * opens the records behind it. The print-out is this page; the Excel file holds the same figures. Managers only.
 */
export const instant = false;

const PRINT_CSS = `
@page { size: A4; margin: 10mm; }
@media print {
  aside, [data-print-hide] { display: none !important; }
  main { padding-left: 0 !important; }
  body { background: #fff !important; }
  section { break-inside: avoid; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

function Card({ id, title, sub, more, failed, children, className = "" }: { id: string; title: string; sub: string; more?: { href: string; label: string }; failed?: boolean; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} className={`min-w-0 rounded-xl border border-[#E1E7E2] bg-white p-4 sm:p-5 print:p-3 ${className}`}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={id} className="text-sm font-bold text-[#17251E]">{title} <span className="font-normal text-[#5E6B63]">{sub}</span></h2>
        {more ? <Link href={more.href} className="text-xs font-semibold text-[#28583F] hover:underline" data-print-hide>{more.label}</Link> : null}
      </div>
      {failed ? <p role="alert" className="py-8 text-center text-sm font-semibold text-red-800">This part could not be loaded. Reload the page to try again.</p> : children}
    </section>
  );
}

const TONE = { good: "text-[#1F7A4D]", bad: "text-red-800", plain: "text-[#5E6B63]" } as const;

function FigureCell({ f }: { f: Figure }) {
  return (
    <Link href={f.href} className="flex min-w-0 flex-col bg-white px-4 py-3 transition hover:bg-[#F7FAF4] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1F5135]">
      <span className="text-[11px] font-semibold text-[#5E6B63]">{f.label}</span>
      <span className={`mt-0.5 text-xl font-bold tabular-nums ${f.value === null ? "text-red-800" : f.value.startsWith("-") ? "text-red-800" : "text-[#17251E]"}`}>{f.value ?? "Not loaded"}</span>
      {f.change ? <span className={`text-[11px] font-semibold ${TONE[f.change.tone]}`}>{f.change.text}{f.before && f.change.text !== "nothing before" ? <span className="font-normal text-[#5E6B63]">, was {f.before}</span> : null}</span> : null}
      <span className="mt-0.5 text-[11px] text-[#5E6B63]">{f.detail}</span>
    </Link>
  );
}

function NeedsYou({ problems }: { problems: Problem[] }) {
  if (problems.length === 0) return <p className="py-8 text-center text-sm font-semibold text-[#1F7A4D]">Nothing needs a decision now.</p>;
  return (
    <ol className="divide-y divide-[#EEF1EE]">
      {problems.map((p, i) => (
        <li key={p.key} className="py-2.5 first:pt-0 last:pb-0">
          <Link href={p.href} className="group grid grid-cols-[1.25rem_1fr_auto] gap-x-2">
            <span className="text-sm font-bold tabular-nums text-[#8C1D18]">{i + 1}</span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-[#17251E] group-hover:underline">{p.title}</span>
              <span className="block text-xs text-[#5E6B63]">{p.evidence}</span>
              <span className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-[#28583F]">{p.action}<ArrowRight size={12} aria-hidden data-print-hide /></span>
            </span>
            {p.amount === null ? <span /> : <span className="text-sm font-bold tabular-nums text-[#17251E]">{formatCurrencyAmount("USD", p.amount)}</span>}
          </Link>
        </li>
      ))}
    </ol>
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
  const r = await directorOverview(view, anchor, now, actor !== null && hasPricePermission(actor));
  const p = r.period;

  const arrow = "flex h-8 w-8 items-center justify-center rounded-md border border-[#D5DDD6] bg-white text-[#17251E] hover:bg-[#F1F6F2]";
  const updated = now.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Harare" });
  const block = "overflow-hidden rounded-xl border border-[#E1E7E2] bg-[#E8ECE8]";
  return (
    <div className="min-h-screen bg-[#F7F8F6] print:bg-white">
      <style>{PRINT_CSS}</style>
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[#E8EBE6] bg-white px-4 py-3 sm:px-6">
          <h1 className="mr-auto max-md:min-h-12 max-md:pl-14 max-md:pt-2 print:min-h-0! print:p-0! text-lg font-bold text-[#17251E]">Director&apos;s page <span className="hidden text-xs font-normal text-[#5E6B63] print:inline">{p.label}. Printed at {updated}</span></h1>
          <nav aria-label="Period" className="flex flex-wrap items-center gap-1.5" data-print-hide>
            {periodTabs(view, view === "week" || view === "month" ? anchor : p.dateFrom, now).map((t) => (
              <Link key={t.key} href={t.href} aria-current={t.active ? "page" : undefined} className={`flex h-8 items-center rounded-md px-3 text-xs font-semibold ${t.active ? "bg-[#173D2E] text-white" : "bg-[#EEF2EE] text-[#3D4A42] hover:bg-[#E2E9E3]"}`}>{t.label}</Link>
            ))}
            <Link href={p.previousHref} aria-label="Earlier" className={`sm:ml-2 ${arrow}`}><ChevronLeft size={16} aria-hidden /></Link>
            <span className="text-center sm:min-w-32 text-xs font-bold text-[#17251E]">{p.label}</span>
            {p.nextHref ? <Link href={p.nextHref} aria-label="Later" className={arrow}><ChevronRight size={16} aria-hidden /></Link> : <span aria-hidden className={`${arrow} opacity-35`}><ChevronRight size={16} /></span>}
          </nav>
          <div className="flex items-center gap-1.5" data-print-hide>
            <PrintButton />
            <a href={`/api/reports/director/${view}/export?week=${anchor}`} className="inline-flex items-center gap-2 rounded-xl border border-[#E7ECE7] bg-white px-4 py-2 text-sm font-semibold text-[#17251E] hover:bg-gray-50"><FileSpreadsheet size={15} aria-hidden /> Excel</a>
          </div>
        </header>

        <div className="space-y-4 p-4 sm:px-6 print:space-y-2 print:p-0">
          <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
            <section aria-labelledby="f-period">
              <h2 id="f-period" className="mb-1.5 text-xs font-semibold text-[#5E6B63]">{p.label}, against {r.before.label}</h2>
              <div className={`${block} grid grid-cols-2 gap-px ${r.figures.period.length === 4 ? "lg:grid-cols-4 print:grid-cols-4" : "lg:grid-cols-3 print:grid-cols-3"}`}>{r.figures.period.map((f) => <FigureCell key={f.key} f={f} />)}</div>
            </section>
            <section aria-labelledby="f-now">
              <h2 id="f-now" className="mb-1.5 text-xs font-semibold text-[#5E6B63]">Right now, {updated}</h2>
              <div className={`${block} grid grid-cols-2 gap-px`}>{r.figures.position.map((f) => <FigureCell key={f.key} f={f} />)}</div>
            </section>
          </div>
          {r.otherCurrencyOrders > 0 ? <p className="text-xs text-[#5E6B63]">All money is USD. {r.otherCurrencyOrders} order{r.otherCurrencyOrders === 1 ? "" : "s"} in another currency {r.otherCurrencyOrders === 1 ? "is" : "are"} not in these figures.</p> : null}
          {r.failed.length > 0 ? <p role="alert" className="rounded-lg bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">Could not be loaded: {r.failed.join(", ")}. The list of problems may be incomplete.</p> : null}

          <div className="grid gap-4 xl:grid-cols-2">
            <Card id="needs" title="Needs you" sub="the most money first"><NeedsYou problems={r.problems} /></Card>
            <Card id="waiting" title="Where orders are waiting" sub={r.waiting && r.waiting.oldestDays !== null ? r.waiting.oldestDays === 0 ? "right now, none longer than a day" : `right now, the longest ${r.waiting.oldestDays} day${r.waiting.oldestDays === 1 ? "" : "s"}` : "right now"} more={{ href: "/reports/director/waiting", label: "Every order" }} failed={r.waiting === null}>
              {r.waiting ? <WaitingOrdersChart rows={r.waiting.rows} listHref="/reports/director/waiting" /> : null}
              {r.waitingTruncated ? <p className="mt-1 text-[11px] text-amber-900">Too many orders to count them all.</p> : null}
            </Card>
          </div>

          <Card id="sales" title="What became of the orders" sub={`${p.trendLabel}, by order date, before VAT`} more={{ href: r.lostHref, label: "Lost sales" }} failed={r.sales === null}>
            {r.sales ? <SalesOverTimeChart sales={r.sales} hrefs={r.sales.points.map((x) => { const d = bucketDateRange(x.bucket, "day"); return `/insights?tab=orders&from=${d.dateFrom}&to=${d.dateTo}`; })} whyHref={`/insights?tab=lines&from=${p.trendFrom}&to=${p.dateTo}`} /> : null}
          </Card>

          <div className={`grid items-start gap-4 *:min-w-0 print:grid-cols-2 print:gap-2 ${r.canSeeCosts ? "xl:grid-cols-3" : "xl:grid-cols-2"}`}>
            {r.canSeeCosts ? <Card id="trips" className="print:col-span-2" title="What each trip earned" sub="lowest first" more={{ href: `/reports/profitability?from=${p.dateFrom}&to=${p.dateTo}`, label: "Profitability" }} failed={r.trips === null}>{r.trips ? <TripResultsChart trips={r.trips} /> : null}</Card> : null}
            <Card id="customers" title="Best customers" sub="by value ordered" more={{ href: "/customers", label: "Customers" }} failed={r.customers === null}>
              <RankedBars colour="#3E78A8" empty="No priced orders in this period." rows={(r.customers ?? []).map((c) => ({ key: c.id, name: c.name, href: `/customers/${c.id}`, value: c.value, detail: `${c.orders} order${c.orders === 1 ? "" : "s"}${c.unpriced ? `, ${c.unpriced} line(s) without a price` : ""}` }))} />
            </Card>
            <Card id="short" title="Not supplied" sub="products that cost the most" more={{ href: r.lostHref, label: "Lost sales" }} failed={r.products === null}>
              <RankedBars colour={COLOURS.lost} empty="Nothing was short on the orders compared in this period." rows={(r.products ?? []).filter((x) => x.lost > 0).map((x) => ({ key: x.key, name: x.product, href: x.productId ? `${r.lostHref}&productId=${x.productId}` : null, value: x.lost, detail: `${x.short.toLocaleString("en-US")} of ${x.ordered.toLocaleString("en-US")} ${x.unit}, on ${x.ordersShort} of ${x.orders} order${x.orders === 1 ? "" : "s"}` }))} />
            </Card>
          </div>
        </div>
      </main>
    </div>
  );
}
