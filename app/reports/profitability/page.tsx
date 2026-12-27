import { Trail } from "@/components/system/trail";
import Link from "next/link";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getProfitabilityReport, resolveProfitPeriod, type ProfitabilityReport } from "@/lib/profitability/report";
import { rankBy } from "@/lib/profitability/economics";
import { listDepots } from "@/lib/costs/queries";
import { DataCompletenessBadge, type CompletenessPart } from "@/components/kpi/data-completeness-badge";
import { KpiSparkline } from "@/components/kpi/kpi-sparkline";
import Sidebar from "../../components/sidebar";
import { PrintButton } from "../management/pack/print-button";
import { PagedTable } from "../director/_components/paged-table";
import { CostStructure, CostTrend, LeakageBars, OrdersScatter, SignedBars, Waterfall } from "./_components/charts";
import { DensityMap } from "./_components/density-map";

/**
 * Milestone 17D -- Trip cost and profitability. Management-only. All money
 * is USD (the pricing currency) at prices as entered; other currencies are
 * excluded and counted. Every chart has an insight title computed from the
 * data, a "how to read this" line, exact tooltips, an honest empty state and
 * a data-completeness badge.
 */
export const instant = false;

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "trips", label: "Trips" },
  { id: "routes", label: "Routes & map" },
  { id: "products", label: "Products" },
  { id: "customers", label: "Customers" },
  { id: "fleet", label: "Vehicles & drivers" },
  { id: "costs", label: "Cost structure" },
] as const;
type Tab = (typeof TABS)[number]["id"];

const usd = (v: string | number | null) => (v === null ? "—" : `USD ${Number(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const card = "overflow-hidden rounded-xl border border-[#E8EBE6] bg-white";

function ChartCard({ insight, howToRead, badge, children }: { insight: string; howToRead: string; badge: { subject: string; total: number; parts: CompletenessPart[] }; children: ReactNode }) {
  return (
    <section className={`${card} p-4`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <h3 className="text-sm font-bold text-[#17251E]">{insight}</h3>
          <p className="mt-0.5 text-[11px] text-gray-500">How to read this: {howToRead}</p>
        </div>
        <DataCompletenessBadge subject={badge.subject} total={badge.total} parts={badge.parts} />
      </div>
      {children}
    </section>
  );
}

function tripBadge(r: ProfitabilityReport) {
  const t = r.completeness.trips;
  return { subject: "trips", total: t.total, parts: [{ label: "settled (actual cost)", count: t.settled, tone: "good" as const }, { label: "provisional (advance/standard)", count: t.provisional, tone: "warn" as const }, { label: "no USD cost", count: t.missing, tone: "missing" as const }] };
}
function orderBadge(r: ProfitabilityReport) {
  const o = r.completeness.orders;
  return { subject: "orders", total: o.total, parts: [{ label: "fully costed (true margin)", count: o.costed, tone: "good" as const }, { label: "cost not loaded", count: o.total - o.costed, tone: "missing" as const }] };
}

export default async function ProfitabilityPage({ searchParams }: { searchParams: Promise<{ tab?: string; from?: string; to?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const sp = await searchParams;
  const tab: Tab = TABS.some((t) => t.id === sp.tab) ? (sp.tab as Tab) : "overview";
  const period = resolveProfitPeriod(sp.from, sp.to, new Date());
  const [r, depots] = await Promise.all([getProfitabilityReport(period), tab === "routes" ? listDepots() : Promise.resolve([])]);
  const curLabel = `${period.from} to ${period.to}`;
  const priorLabel = `${period.priorFrom} to ${period.priorTo}`;
  const q = (t: string) => `/reports/profitability?${new URLSearchParams({ tab: t, from: period.from, to: period.to }).toString()}`;
  const excl = r.completeness.excluded;

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <style>{`@page { size: A4; margin: 12mm; } @media print { aside, [data-print-hide] { display: none !important; } main { padding-left: 0 !important; } header.sticky { position: static !important; } section { break-inside: avoid; } }`}</style>
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <Trail parts={["Other pages", "Reports", "Profitability"]} />
            <h1 className="mt-1 text-lg font-bold text-[#17251E]">Trip cost &amp; profitability</h1>
          </div>
          <div data-print-hide><PrintButton /></div>
        </header>
        <div className="space-y-5 p-8">
          <div className="flex flex-wrap items-end justify-between gap-3" data-print-hide>
            <nav className="flex flex-wrap gap-1 rounded-xl border border-[#E8EBE6] bg-white p-1" aria-label="Profitability sections">
              {TABS.map((t) => <Link key={t.id} href={q(t.id)} aria-current={tab === t.id ? "page" : undefined} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${tab === t.id ? "bg-[#17251E] text-white" : "text-[#5E6B63] hover:bg-gray-100"}`}>{t.label}</Link>)}
            </nav>
            <form action="/reports/profitability" className="flex items-end gap-2 text-xs">
              <input type="hidden" name="tab" value={tab} />
              <label className="space-y-1"><span className="block text-gray-500">From</span><input type="date" name="from" defaultValue={period.from} className="h-9 rounded-md border border-gray-200 px-2" /></label>
              <label className="space-y-1"><span className="block text-gray-500">To</span><input type="date" name="to" defaultValue={period.to} className="h-9 rounded-md border border-gray-200 px-2" /></label>
              <button type="submit" className="h-9 rounded-md bg-[#17251E] px-3 font-semibold text-white">Show</button>
            </form>
          </div>
          <p className="text-xs text-gray-500">
            Trips that departed {curLabel} ({period.days} days), compared with {priorLabel}. USD at prices as entered.
            {excl.otherCurrencyOrders ? ` ${excl.otherCurrencyOrders} order(s) priced in another currency are left out.` : ""}
            {excl.missingPriceOrders ? ` ${excl.missingPriceOrders} order(s) have a line with no approved price and are not valued.` : ""}
            {excl.otherCostCurrencies.length ? ` Trip cost in ${excl.otherCostCurrencies.join(", ")} is left out.` : ""}
            {r.truncated ? " Only the first 2,000 trips are included." : ""}
          </p>
          <p className="rounded-lg border border-amber-100 bg-amber-50/60 px-3 py-2 text-xs text-amber-900">
            This older report is not the Contribution figure. It also counts the other cost lines entered on a trip (such as the standard running cost) and values each trip its own way, so its totals will not match Contribution. For Contribution per trip and per invoice, open a trip, or use the <Link href="/reports/director" className="font-semibold underline">Director&rsquo;s brief</Link>.
          </p>
          {tab === "overview" ? <Overview r={r} curLabel={curLabel} priorLabel={priorLabel} /> : null}
          {tab === "trips" ? <Trips r={r} /> : null}
          {tab === "routes" ? <Routes r={r} depots={depots.filter((d) => d.isActive).map((d) => ({ id: d.id, name: d.name, lat: d.latitude, lng: d.longitude }))} /> : null}
          {tab === "products" ? <Products r={r} /> : null}
          {tab === "customers" ? <Customers r={r} /> : null}
          {tab === "fleet" ? <Fleet r={r} /> : null}
          {tab === "costs" ? <Costs r={r} /> : null}
        </div>
      </main>
    </div>
  );
}

function Comparison({ label, now, before, series, polarity }: { label: string; now: number; before: number; series: number[]; polarity: "up-good" | "down-good" }) {
  const change = before === 0 ? null : Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
  const good = change === null ? null : (polarity === "up-good") === change > 0;
  return (
    <div className="rounded-lg border border-gray-100 bg-white p-3">
      <p className="text-[11px] text-gray-500">{label}</p>
      <p className="mt-1 text-lg font-bold tabular-nums text-[#17251E]">{usd(now)}</p>
      <p className={`text-[11px] ${good === null ? "text-gray-500" : good ? "text-emerald-700" : "text-red-700"}`}>was {usd(before)}{change !== null ? ` (${change > 0 ? "+" : ""}${change}%)` : ""}</p>
      <KpiSparkline points={series} label={`${label}, last 8 weeks`} />
      <p className="text-[10px] text-gray-500">Line: last 8 weeks</p>
    </div>
  );
}

function Overview({ r, curLabel, priorLabel }: { r: ProfitabilityReport; curLabel: string; priorLabel: string }) {
  const w = r.waterfall;
  const p = r.priorWaterfall;
  const loss = r.orders.filter((o) => o.loss).length;
  const steps = [
    { label: "Sales", value: Number(w.sales), kind: "total" as const },
    { label: "Delivery cost", value: Number(w.deliveryCost), kind: "decrease" as const },
    { label: "Delivery-adjusted", value: Number(w.deliveryAdjusted), kind: "total" as const },
    { label: "Uncosted orders", value: Number(w.uncostedAdjusted), kind: "decrease" as const },
    { label: "Costed orders", value: Number(w.costedAdjusted), kind: "total" as const },
    { label: "Product cost", value: Number(w.productCost), kind: "decrease" as const },
    { label: "True margin", value: Number(w.trueMargin), kind: "total" as const },
  ];
  const lk = r.leakage;
  const leakRows = [
    { kind: "Confirmed lost sales", current: Number(lk.current.confirmedLost), prior: Number(lk.prior.confirmedLost) },
    { kind: "Awaiting decision", current: Number(lk.current.awaitingDecision), prior: Number(lk.prior.awaitingDecision) },
    { kind: "Rejected at delivery", current: Number(lk.current.rejectedAtDelivery), prior: Number(lk.prior.rejectedAtDelivery) },
    { kind: "Credit notes", current: Number(lk.current.creditNotes), prior: Number(lk.prior.creditNotes) },
    { kind: "Delivery cost", current: Number(lk.current.deliveryCost), prior: Number(lk.prior.deliveryCost) },
  ];
  const biggest = [...leakRows].sort((a, b) => b.current - a.current)[0];
  return (
    <div className="space-y-5">
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Comparison label="Sales on trips" now={Number(w.sales)} before={Number(p.sales)} series={r.series.map((s) => s.sales)} polarity="up-good" />
        <Comparison label="Delivery cost" now={Number(w.deliveryCost)} before={Number(p.deliveryCost)} series={r.series.map((s) => s.cost)} polarity="down-good" />
        <Comparison label="Delivery-adjusted sales" now={Number(w.deliveryAdjusted)} before={Number(p.deliveryAdjusted)} series={r.series.map((s) => s.deliveryAdjusted)} polarity="up-good" />
        <div className="rounded-lg border border-gray-100 bg-white p-3">
          <p className="text-[11px] text-gray-500">True margin (fully-costed orders only)</p>
          <p className="mt-1 text-lg font-bold tabular-nums text-[#17251E]">{w.costedOrders ? usd(w.trueMargin) : "cost not loaded"}</p>
          <p className="text-[11px] text-gray-500">{w.costedOrders} of {w.includedOrders} order(s) fully costed{p.costedOrders ? `; was ${usd(p.trueMargin)}` : ""}</p>
          <Link href="/routes-costs?tab=products&filter=missing" className="text-[11px] font-semibold text-[#1F7A4D] hover:underline" data-print-hide>Load product costs</Link>
        </div>
      </section>

      <ChartCard
        insight={w.includedOrders === 0 ? "No priced, costed delivery in this period yet" : `Delivery took ${usd(w.deliveryCost)} of ${usd(w.sales)} sales; true margin is known for ${w.costedOrders} of ${w.includedOrders} orders`}
        howToRead="From sales value to delivery-adjusted sales (after each order's share of trip cost) to true margin (after product cost). Orders without a full product cost are taken out as one step, so true margin never pretends to cover them."
        badge={orderBadge(r)}
      >
        <Waterfall steps={steps} />
      </ChartCard>

      <ChartCard
        insight={r.orders.length === 0 ? "No order to plot yet" : loss ? `${loss} of ${r.orders.length} orders cost more to deliver than they sold for` : `All ${r.orders.length} orders covered their delivery cost`}
        howToRead="One dot per order: sales value across, its share of trip cost up. Dots above the dashed diagonal lost money on delivery (red). Hover for exact figures."
        badge={tripBadge(r)}
      >
        <OrdersScatter points={r.orders} />
        {r.orders.length > 600 ? <p className="mt-1 text-[11px] text-gray-500">Showing the first 600 of {r.orders.length} orders.</p> : null}
      </ChartCard>

      <ChartCard
        insight={biggest && biggest.current > 0 ? `The largest leak this period is ${biggest.kind.toLowerCase()}: ${usd(biggest.current)}` : "No leakage recorded this period"}
        howToRead={`Each kind on its own, ${curLabel} against ${priorLabel}. They are different things and are never added together; awaiting decision is not yet lost.${lk.unpriced.confirmed || lk.unpriced.awaiting ? ` Unpriced lines not valued: ${lk.unpriced.confirmed} confirmed, ${lk.unpriced.awaiting} awaiting.` : ""}${lk.unpriced.creditNotesOther ? ` ${lk.unpriced.creditNotesOther} credit note(s) in another or unrecorded currency left out.` : ""}`}
        badge={tripBadge(r)}
      >
        <LeakageBars rows={leakRows} currentLabel={curLabel} priorLabel={priorLabel} />
      </ChartCard>
    </div>
  );
}

function Trips({ r }: { r: ProfitabilityReport }) {
  const trips = r.trips;
  const withResult = trips.filter((t) => t.deliveryAdjusted !== null);
  const losing = withResult.filter((t) => Number(t.deliveryAdjusted) < 0).length;
  const avgDrops = trips.length ? (trips.reduce((s, t) => s + t.drops, 0) / trips.length).toFixed(1) : "—";
  const bars = [...withResult].sort((a, b) => Number(a.deliveryAdjusted) - Number(b.deliveryAdjusted)).slice(0, 30).map((t) => ({ label: t.reference, value: Number(t.deliveryAdjusted), secondary: [{ label: "Sales", value: usd(t.sales) }, { label: "Trip cost", value: `${usd(t.cost)} (${t.costBases.join("+").toLowerCase()})` }, { label: "Drops", value: String(t.drops) }] }));
  const variance = trips.filter((t) => t.advanceVsActual !== null);
  return (
    <div className="space-y-5">
      <ChartCard insight={withResult.length === 0 ? "No trip has both sales and cost yet" : `${losing} of ${withResult.length} trips cost more than the sales they carried; ${avgDrops} drops per trip on average`} howToRead="Delivery-adjusted result per trip (sales carried minus trip cost), lowest first, up to 30 trips. Red = the trip lost money before product cost." badge={tripBadge(r)}>
        <SignedBars rows={bars} valueLabel="Delivery-adjusted (USD)" emptyText="No trip has both sales and a USD cost in this period." />
      </ChartCard>
      <ChartCard insight={variance.length === 0 ? "No settled trip with an advance yet" : `Settled trips spent ${usd(variance.reduce((s, t) => s + Number(t.advanceVsActual), 0).toFixed(2))} ${variance.reduce((s, t) => s + Number(t.advanceVsActual), 0) >= 0 ? "more" : "less"} than advanced, in total`} howToRead="Every trip in the period. Advance vs actual = actual trip cash (cash spent plus company fuel account) minus the advance issued; only for settled trips with an advance. Km basis: actual (odometer) when recorded, else routed/estimated." badge={tripBadge(r)}>
        <PagedTable
          columns={["Trip", "Departed", "Corridor", "Drops", "Sales", "Trip cost (basis)", "Delivery-adjusted", "Km (basis)", "Per km", "Cost per drop", "Advance vs actual"]}
          rows={trips.map((t) => [t.reference, t.date, t.corridorName ?? "—", String(t.drops), usd(t.sales), t.cost === null ? "no USD cost" : `${usd(t.cost)} (${t.costBases.join("+").toLowerCase()})`, usd(t.deliveryAdjusted), t.km === null ? "—" : `${t.km} (${(t.kmBasis ?? "").toLowerCase()})`, t.profitPerKm === null ? "—" : usd(t.profitPerKm), t.costPerDrop === null ? "—" : usd(t.costPerDrop), t.advanceVsActual === null ? "—" : usd(t.advanceVsActual)])}
          emptyText="No trip departed in this period."
        />
      </ChartCard>
    </div>
  );
}

function Routes({ r, depots }: { r: ProfitabilityReport; depots: { id: string; name: string; lat: number; lng: number }[] }) {
  const rows = rankBy(r.corridors, (c) => c.deliveryAdjusted, "desc", 50);
  const worst = [...r.corridors].sort((a, b) => Number(a.deliveryAdjusted) - Number(b.deliveryAdjusted))[0];
  const km = new Map(r.corridorKm.map((k) => [k.key, k]));
  return (
    <div className="space-y-5">
      <ChartCard insight={rows.length === 0 ? "No corridor results yet" : `${worst.label} has the weakest delivery-adjusted result: ${usd(worst.deliveryAdjusted)}`} howToRead="Delivery-adjusted sales by the corridor set on each trip. Trips without a corridor are grouped as 'No corridor set'." badge={tripBadge(r)}>
        <SignedBars rows={rows.map((c) => ({ label: c.label, value: Number(c.deliveryAdjusted), secondary: [{ label: "Sales", value: usd(c.sales) }, { label: "Delivery cost", value: usd(c.cost) }, { label: "Cost % of sales", value: c.costPercentOfSales === null ? "—" : `${c.costPercentOfSales}%` }] }))} valueLabel="Delivery-adjusted (USD)" emptyText="No trip with sales and cost in this period." />
        <div className="mt-3">
          <PagedTable columns={["Corridor", "Orders", "Sales", "Delivery cost", "Cost % of sales", "Delivery-adjusted", "True margin", "Cost per km"]} rows={rows.map((c) => [c.label, String(c.count), usd(c.sales), usd(c.cost), c.costPercentOfSales === null ? "—" : `${c.costPercentOfSales}%`, usd(c.deliveryAdjusted), c.trueMargin === null ? "cost not loaded" : usd(c.trueMargin), km.get(c.key)?.costPerKm === null || !km.get(c.key) ? "—" : usd(km.get(c.key)!.costPerKm)])} emptyText="No corridor results." />
        </div>
      </ChartCard>
      <ChartCard insight={r.density.length === 0 ? "No delivered order has a pinned location yet" : `${r.density.length} delivery locations; ${r.density.filter((d) => d.marginPercent !== null && d.marginPercent < 0).length} lost money on delivery`} howToRead="Delivery density and route profitability on one map." badge={{ subject: "delivered orders", total: r.density.reduce((s, d) => s + d.deliveries, 0) + r.unlocatedOrders, parts: [{ label: "on the map (pinned)", count: r.density.reduce((s, d) => s + d.deliveries, 0), tone: "good" }, { label: "location not pinned", count: r.unlocatedOrders, tone: "missing" }] }}>
        <DensityMap points={r.density} depots={depots} />
      </ChartCard>
    </div>
  );
}

function Products({ r }: { r: ProfitabilityReport }) {
  const rows = rankBy(r.products, (p) => p.deliveryAdjusted, "desc", 500);
  const costed = r.products.filter((p) => p.trueMargin !== null).length;
  const h = r.heatmap;
  const cell = (product: string, corridor: string) => h.cells.find((c) => c.product === product && c.corridor === corridor);
  const shade = (m: number | null) => (m === null ? "bg-gray-50 text-gray-500" : m < 0 ? "bg-red-100 text-red-900" : "bg-emerald-50 text-emerald-900");
  return (
    <div className="space-y-5">
      <ChartCard insight={rows.length === 0 ? "No product sold on a trip in this period" : `True margin is known for ${costed} of ${r.products.length} products`} howToRead="Each order's share of trip cost is split across its lines by line value. True margin only where every line of the product has a cost in the same unit as sold." badge={{ subject: "products", total: r.products.length, parts: [{ label: "fully costed", count: costed, tone: "good" }, { label: "cost not loaded or unit differs", count: r.products.length - costed, tone: "missing" }] }}>
        <SignedBars rows={rows.slice(0, 20).map((p) => ({ label: p.label, value: Number(p.deliveryAdjusted), secondary: [{ label: "Sales", value: usd(p.sales) }, { label: "Delivery cost share", value: usd(p.allocatedCost) }, { label: "True margin", value: p.trueMargin === null ? "cost not loaded" : usd(p.trueMargin) }] }))} valueLabel="Delivery-adjusted (USD)" emptyText="No product lines in this period." />
        <div className="mt-3">
          <PagedTable columns={["Product", "Lines", "Sales", "Delivery cost share", "Delivery-adjusted", "Product cost", "True margin"]} rows={rows.map((p) => [p.label, `${p.lines} (${p.costedLines} costed)`, usd(p.sales), usd(p.allocatedCost), usd(p.deliveryAdjusted), p.productCost === null ? "cost not loaded" : usd(p.productCost), p.trueMargin === null ? "cost not loaded" : usd(p.trueMargin)])} emptyText="No product lines." />
        </div>
      </ChartCard>
      <ChartCard insight={h.products.length === 0 ? "No product and route combination yet" : `Delivery-adjusted margin by product and corridor (top ${h.products.length} products by sales)`} howToRead="Each cell: delivery-adjusted sales as % of sales for that product on that corridor. Red = delivery cost exceeded sales there. Empty = not sold on that corridor. Hover a cell for the exact figures." badge={tripBadge(r)}>
        {h.products.length === 0 ? <p className="text-xs text-gray-500">Nothing to show.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead><tr><th scope="col" className="px-2 py-1 text-gray-500">Product</th>{h.corridors.map((c) => <th key={c} scope="col" className="px-2 py-1 text-gray-500">{c}</th>)}</tr></thead>
              <tbody>
                {h.products.map((p) => (
                  <tr key={p} className="border-t border-gray-50">
                    <th scope="row" className="px-2 py-1 font-semibold text-[#17251E]">{p}</th>
                    {h.corridors.map((c) => { const x = cell(p, c); return <td key={c} title={x ? `Sales USD ${x.sales.toFixed(2)}, delivery-adjusted USD ${x.deliveryAdjusted.toFixed(2)}` : "Not sold on this corridor"} className={`px-2 py-1 tabular-nums ${x ? shade(x.marginPercent) : "text-gray-300"}`}>{x ? (x.marginPercent === null ? "—" : `${x.marginPercent}%`) : "·"}</td>; })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ChartCard>
    </div>
  );
}

function Customers({ r }: { r: ProfitabilityReport }) {
  const rows = rankBy(r.customers, (c) => c.deliveryAdjusted, "asc", 500);
  const m = r.minimumOrder;
  return (
    <div className="space-y-5">
      <ChartCard insight={m === null ? "No trip cost per drop yet" : `Average delivery cost per drop was ${usd(m.averageCostPerDrop)}; ${m.ordersBelow} of ${m.ordersConsidered} orders were worth less than that`} howToRead="Average delivery cost per drop = trip cost / drops, over trips with a USD cost. An order worth less than this does not, on average, cover its own drop. This is an observation from the period, not a recommended minimum order value." badge={tripBadge(r)}>
        <SignedBars rows={rows.slice(0, 20).map((c) => ({ label: c.label, value: Number(c.deliveryAdjusted), secondary: [{ label: "Orders", value: String(c.count) }, { label: "Average drop size", value: usd((Number(c.sales) / Math.max(1, c.count)).toFixed(2)) }, { label: "Delivery cost", value: usd(c.cost) }, { label: "Cost % of sales", value: c.costPercentOfSales === null ? "—" : `${c.costPercentOfSales}%` }] }))} valueLabel="Delivery-adjusted (USD)" emptyText="No customer with priced, costed deliveries." />
        <p className="mt-1 text-[11px] text-gray-500">Lowest delivery-adjusted result first (up to 20 customers).</p>
        <div className="mt-3">
          <PagedTable columns={["Customer", "Orders", "Average order (drop size)", "Sales", "Delivery cost", "Cost % of sales", "Delivery-adjusted", "True margin"]} rows={rows.map((c) => [c.label, String(c.count), usd((Number(c.sales) / Math.max(1, c.count)).toFixed(2)), usd(c.sales), usd(c.cost), c.costPercentOfSales === null ? "—" : `${c.costPercentOfSales}%`, usd(c.deliveryAdjusted), c.trueMargin === null ? "cost not loaded" : usd(c.trueMargin)])} emptyText="No customer results." />
        </div>
      </ChartCard>
    </div>
  );
}

function Fleet({ r }: { r: ProfitabilityReport }) {
  const fuelRow = (x: { fuelL100: number | null; fuelStandardL100: number | null; fuelTripsMeasured: number }) => (x.fuelL100 === null ? "no litres recorded" : `${x.fuelL100} L/100 km${x.fuelStandardL100 !== null ? ` vs standard ${x.fuelStandardL100} (${x.fuelL100 > x.fuelStandardL100 ? "+" : ""}${(x.fuelL100 - x.fuelStandardL100).toFixed(2)})` : " (no standard)"} over ${x.fuelTripsMeasured} trip(s)`);
  const over = r.vehicles.filter((v) => v.fuelL100 !== null && v.fuelStandardL100 !== null && v.fuelL100 > v.fuelStandardL100).length;
  return (
    <div className="space-y-5">
      <ChartCard insight={r.vehicles.length === 0 ? "No vehicle ran a trip in this period" : `${over} vehicle(s) used more fuel than their standard`} howToRead="Cost per km = trip cost / km over trips with both (actual km where recorded). Fuel L/100 km = litres on settled fuel receipts / actual km, only for settled trips whose every fuel line has litres. Standard from Routes & costs > Vehicle rates." badge={tripBadge(r)}>
        <SignedBars rows={r.vehicles.map((v) => ({ label: v.label, value: v.deliveryAdjusted, secondary: [{ label: "Trips", value: String(v.trips) }, { label: "Km", value: String(v.km) }, { label: "Cost per km", value: v.costPerKm === null ? "—" : usd(v.costPerKm) }, { label: "Fuel", value: fuelRow(v) }] }))} valueLabel="Delivery-adjusted (USD)" emptyText="No vehicle results." />
        <div className="mt-3">
          <PagedTable columns={["Vehicle", "Trips", "Km", "Cost per km", "Fuel efficiency", "Delivery-adjusted"]} rows={r.vehicles.map((v) => [v.label, String(v.trips), String(v.km), v.costPerKm === null ? "—" : usd(v.costPerKm), fuelRow(v), usd(v.deliveryAdjusted)])} emptyText="No vehicle results." />
        </div>
      </ChartCard>
      <ChartCard insight={r.driverUnsettled.length === 0 ? "Every driver's advances are settled" : `${r.driverUnsettled.length} driver(s) hold unsettled advances now`} howToRead="Drivers: trips, km, cost per km and fuel as above. Unsettled advances are a position now (not limited to the period), USD only." badge={tripBadge(r)}>
        <PagedTable columns={["Driver", "Trips", "Km", "Cost per km", "Fuel efficiency", "Delivery-adjusted"]} rows={r.drivers.map((d) => [d.label, String(d.trips), String(d.km), d.costPerKm === null ? "—" : usd(d.costPerKm), fuelRow(d), usd(d.deliveryAdjusted)])} emptyText="No driver results." />
        <h4 className="mt-4 text-xs font-semibold text-[#17251E]">Unsettled advances by driver (now)</h4>
        <PagedTable columns={["Driver", "Trips unsettled", "USD issued", "Overdue"]} rows={r.driverUnsettled.map((d) => [d.driver, String(d.trips), usd(d.usd), String(d.overdue)])} emptyText="Every advance has been settled." />
      </ChartCard>
    </div>
  );
}

function Costs({ r }: { r: ProfitabilityReport }) {
  const s = r.costStructure;
  const top = s.rows[0];
  const categories = [...new Set(r.series.flatMap((p) => Object.keys(p.byCategory)))];
  const latest = [...r.series].reverse().find((p) => p.costPercentOfSales !== null);
  return (
    <div className="space-y-5">
      <ChartCard insight={top ? `${top.category} is the largest cost: ${top.percent}% of ${usd(s.total)}` : "No trip cost recorded"} howToRead="Trip cost by category. Settled trips are split by what was actually spent (fuel paid in cash and fuel drawn on the company fuel account shown separately); unsettled trips appear as 'Advance (not yet settled)'. Standard lines are marked." badge={tripBadge(r)}>
        <CostStructure slices={s.rows} />
      </ChartCard>
      <ChartCard insight={latest ? `Delivery cost was ${latest.costPercentOfSales}% of sales in the week of ${latest.week}` : "No week with both sales and cost yet"} howToRead="Weekly cost by category (bars) and cost as a percentage of the sales those trips carried (line, right axis). Last 8 weeks, by departure date." badge={tripBadge(r)}>
        <CostTrend points={r.series} categories={categories} />
      </ChartCard>
    </div>
  );
}
