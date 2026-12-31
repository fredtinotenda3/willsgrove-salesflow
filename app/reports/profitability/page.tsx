import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, FileSpreadsheet } from "lucide-react";
import Sidebar from "@/app/components/sidebar";
import { ContributionWeeksChart, EarnersChart } from "@/components/charts/contribution";
import { DataTable, type Column } from "@/components/money/data-table";
import { StepBars } from "@/components/money/step-bars";
import { getCurrentUser } from "@/lib/auth/current-user";
import { changeOf } from "@/lib/director/overview-core";
import { dayLabel } from "@/lib/director/period";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { getProfitabilityReport, profitPresets, resolveProfitPeriod, type ProfitabilityReport } from "@/lib/profitability/report";
import { NO_ROUTE, findings, type Finding, type Result, type Tab } from "@/lib/profitability/results";
import { PrintButton } from "../management/pack/print-button";

/**
 * Milestone 93 -- what makes money and what loses it. One result, the contribution, for trips, routes, customers,
 * products and orders; each table adds up to the same total. Only trips whose costs are all known are in it, and what is
 * missing has its own tab. A name opens the records behind it. Managers only.
 */
export const instant = false;

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "trips", label: "Trips and routes" },
  { id: "customers", label: "Customers" },
  { id: "products", label: "Products" },
  { id: "orders", label: "Orders" },
  { id: "costs", label: "Trip costs" },
  { id: "missing", label: "Missing costs" },
];
/** Links made before this milestone. */
const OLD_TABS: Record<string, Tab> = { routes: "trips", fleet: "costs" };

const PRINT_CSS = `
@page { size: A4 landscape; margin: 10mm; }
@media print {
  aside, [data-print-hide] { display: none !important; }
  main { padding-left: 0 !important; }
  body { background: #fff !important; }
  tr, figure { break-inside: avoid; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

type Params = { tab?: string; from?: string; to?: string; customer?: string; product?: string; route?: string; trip?: string; only?: string };
type LinkTo = (tab: Tab, extra?: Record<string, string>) => string;

const usd = (v: number | string) => formatCurrencyAmount("USD", Number(v));
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const total = (rows: readonly Result[], of: (r: Result) => number) => Math.round(rows.reduce((s, r) => s + of(r), 0) * 100) / 100;

function Card({ title, sub, more, children, className = "" }: { title: string; sub?: string; more?: { href: string; label: string }; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-xl border border-[#E1E7E2] bg-white p-4 sm:p-5 ${className}`}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-bold text-[#17251E]">{title}{sub ? <span className="font-normal text-[#5E6B63]"> {sub}</span> : null}</h2>
        {more ? <Link href={more.href} className="text-xs font-semibold text-[#28583F] hover:underline" data-print-hide>{more.label}</Link> : null}
      </div>
      {children}
    </section>
  );
}

export default async function ProfitabilityPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const sp = await searchParams;
  const now = new Date();
  const wanted = OLD_TABS[sp.tab ?? ""] ?? sp.tab;
  const tab: Tab = TABS.find((t) => t.id === wanted)?.id ?? "overview";
  const period = resolveProfitPeriod(sp.from, sp.to, now);
  const r = await getProfitabilityReport(period);
  const link: LinkTo = (t, extra = {}) => `/reports/profitability?${new URLSearchParams({ tab: t, from: period.from, to: period.to, ...extra })}`;
  const c = r.contribution;
  const left = c.partialTrips + c.notComputedTrips;
  const field = "h-8 rounded-md border border-[#D5DDD6] bg-white px-2 text-xs text-[#17251E]";
  return (
    <div className="min-h-screen bg-[#F7F8F6] print:bg-white">
      <style>{PRINT_CSS}</style>
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="border-b border-[#E8EBE6] bg-white">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
            <div className="mr-auto max-md:min-h-12 max-md:pl-14">
              <h1 className="text-lg font-bold text-[#17251E]">Profitability</h1>
              <p className="text-xs text-[#5E6B63]">Trips that left {dayLabel(period.from)} to {dayLabel(period.to)}</p>
            </div>
            <form action="/reports/profitability" className="flex flex-wrap items-center gap-1.5" data-print-hide>
              {profitPresets(now).map((p) => <Link key={p.label} href={`/reports/profitability?${new URLSearchParams({ tab, from: p.from, to: p.to })}`} aria-current={p.from === period.from && p.to === period.to ? "true" : undefined} className={`flex h-8 items-center rounded-md px-3 text-xs font-semibold ${p.from === period.from && p.to === period.to ? "bg-[#173D2E] text-white" : "bg-[#EEF2EE] text-[#3D4A42] hover:bg-[#E2E9E3]"}`}>{p.label}</Link>)}
              <input type="hidden" name="tab" value={tab} />
              <input type="date" name="from" aria-label="From" defaultValue={period.from} className={field} />
              <input type="date" name="to" aria-label="To" defaultValue={period.to} className={field} />
              <button type="submit" className="h-8 rounded-md bg-[#173D2E] px-3 text-xs font-semibold text-white hover:bg-[#28583F]">Show</button>
            </form>
          </div>
          <div className="flex flex-wrap items-end justify-between gap-x-4 px-4 sm:px-6" data-print-hide>
          <nav aria-label="Profitability" className="flex min-w-0 gap-1 overflow-x-auto">
            {TABS.map((t) => <Link key={t.id} href={link(t.id)} aria-current={tab === t.id ? "page" : undefined} className={`shrink-0 border-b-2 px-3 py-2 text-xs font-semibold ${tab === t.id ? "border-[#1F7A4D] text-[#17251E]" : "border-transparent text-[#5E6B63] hover:text-[#17251E]"}`}>{t.label}{t.id === "missing" && r.missing.products.length + r.missing.trips.length > 0 ? ` (${r.missing.products.length + r.missing.trips.length})` : ""}</Link>)}
          </nav>
            <div className="flex items-center gap-1.5 pb-1.5">
              <PrintButton />
              <a href={`/api/reports/profitability/export?from=${period.from}&to=${period.to}`} className="inline-flex items-center gap-2 rounded-xl border border-[#E7ECE7] bg-white px-4 py-2 text-sm font-semibold text-[#17251E] hover:bg-gray-50"><FileSpreadsheet size={15} aria-hidden /> Excel</a>
            </div>
          </div>
        </header>

        <div className="space-y-4 p-4 sm:px-6 print:p-0">
          {left > 0 && tab !== "missing" ? (
            <p className="rounded-lg border border-[#EAD9A8] bg-[#FFFBEF] px-4 py-2 text-xs text-[#5B4A12]">
              These figures are for {c.completeTrips} of {plural(c.trips, "trip")}. The other {left} {left === 1 ? "has" : "have"} a cost or a price missing and {left === 1 ? "is" : "are"} not counted. <Link href={link("missing")} className="font-semibold underline" data-print-hide>See what is missing</Link>
            </p>
          ) : null}
          {r.truncated ? <p role="alert" className="text-xs font-semibold text-red-800">Too many trips: only the first 2,000 are counted. Choose a shorter period.</p> : null}
          {r.excluded.otherCurrencyOrders > 0 || r.excluded.otherCostCurrencies.length > 0 ? <p className="text-xs text-[#5E6B63]">All money is USD.{r.excluded.otherCurrencyOrders > 0 ? ` ${plural(r.excluded.otherCurrencyOrders, "order")} in another currency not counted.` : ""}{r.excluded.otherCostCurrencies.length > 0 ? ` Trip cost in ${r.excluded.otherCostCurrencies.join(", ")} not counted.` : ""}</p> : null}
          {tab === "overview" ? <Overview r={r} link={link} /> : null}
          {tab === "trips" ? <Trips r={r} link={link} /> : null}
          {tab === "customers" ? <Ranking r={r} rows={r.results.customers} before={r.resultsBefore.customers} noun="customers" name="Customer" href={(x) => link("orders", { customer: x.key })} question="Which customers make money" /> : null}
          {tab === "products" ? <Products r={r} link={link} /> : null}
          {tab === "orders" ? <Orders r={r} sp={sp} link={link} /> : null}
          {tab === "costs" ? <Costs r={r} /> : null}
          {tab === "missing" ? <Missing r={r} /> : null}
          <p className="text-[11px] text-[#5E6B63]">Contribution = goods accepted at the order price, less what they cost to buy, goods thrown away and the cost of the trip. Overheads are not in it.</p>
        </div>
      </main>
    </div>
  );
}

const TONE = { good: "text-[#1F7A4D]", bad: "text-red-800", plain: "text-[#5E6B63]" } as const;

function Overview({ r, link }: { r: ProfitabilityReport; link: LinkTo }) {
  const c = r.contribution;
  const b = r.contributionBefore;
  const known = c.completeTrips > 0;
  const was = b.completeTrips > 0;
  const share = (part: string, whole: string) => (Number(whole) === 0 ? null : Math.round((Number(part) / Number(whole)) * 1000) / 10);
  const figure = (label: string, value: string, now: number | null, before: number | null, o: { points?: boolean; up?: "good" | "plain" }, detail: string, href: string) => ({ label, value: known ? value : "Not known", change: changeOf(known ? now : null, was ? before : null, { up: o.up ?? "good", points: o.points }), detail, href });
  const percent = (v: number | null) => (v === null ? "Not known" : `${v}%`);
  const margin = share(c.contribution, c.sales);
  const costShare = share(c.tripCost, c.sales);
  const figures = [
    figure("Contribution", usd(c.contribution), Number(c.contribution), Number(b.contribution), {}, was ? `${usd(b.contribution)} in the ${r.period.days} days before` : "No known trip in the period before", link("trips")),
    figure("Kept from each $100 sold", margin === null ? "Not known" : usd(margin), margin, share(b.contribution, b.sales), { points: true }, `On ${usd(c.sales)} of sales`, link("customers")),
    figure("Trip cost, share of sales", percent(costShare), costShare, share(b.tripCost, b.sales), { points: true, up: "plain" }, `${usd(c.tripCost)} on ${plural(c.completeTrips, "trip")}`, link("costs")),
    { label: "Trips that lost money", value: known ? `${c.losing} of ${c.completeTrips}` : "Not known", change: null, detail: c.losing > 0 ? usd(total(r.results.trips.filter((t) => t.contribution < 0), (t) => t.contribution)) : "None", href: link("trips") },
    { label: "Purchase cost known", value: percent(c.coveragePercent), change: null, detail: "Share of all sales on trips", href: link("missing") },
  ];
  const list = findings(r.results, link);
  const d = r.invoiceDifferences;
  return (
    <>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[#E1E7E2] bg-[#E8ECE8] lg:grid-cols-5 print:grid-cols-5">
        {figures.map((f) => (
          <Link key={f.label} href={f.href} className="flex min-w-0 flex-col bg-white px-4 py-3 transition last:max-lg:col-span-2 hover:bg-[#F7FAF4] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1F5135] print:last:col-span-1">
            <span className="text-[11px] font-semibold text-[#5E6B63]">{f.label}</span>
            <span className={`mt-0.5 text-xl font-bold tabular-nums ${f.value.startsWith("-") ? "text-red-800" : "text-[#17251E]"}`}>{f.value}</span>
            {f.change ? <span className={`text-[11px] font-semibold ${TONE[f.change.tone]}`}>{f.change.text}</span> : null}
            <span className="mt-0.5 text-[11px] text-[#5E6B63]">{f.detail}</span>
          </Link>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-2 print:grid-cols-2">
        <Card title="Where the money went" sub="on trips with every cost known">
          {known ? <StepBars label="From sales to contribution" money={usd} steps={[
            { key: "sales", label: "Sales", kind: "total", tone: "sales", amount: Number(c.sales) },
            { key: "purchase", label: "Buying the goods", kind: "change", tone: "cost", amount: -Number(c.purchase) },
            ...(Number(c.writeOff) > 0 ? [{ key: "thrown", label: "Thrown away", kind: "change" as const, tone: "loss" as const, amount: -Number(c.writeOff) }] : []),
            { key: "trip", label: "Trips", kind: "change", tone: "cost", amount: -Number(c.tripCost), hint: "Cash and truck hire" },
            { key: "left", label: "Contribution", kind: "result", tone: "gain", amount: Number(c.contribution) },
          ]} /> : <p className="py-10 text-center text-sm text-[#5E6B63]">No trip of this period has every cost yet.</p>}
          {d.invoices > 0 ? <p className="mt-3 text-xs text-[#5B4A12]">On {plural(d.invoices, "invoice")} SAP charged another amount than the order prices: {usd(d.total)} in total. Contribution uses the order prices. <Link href="/insights" className="font-semibold underline" data-print-hide>Compare</Link></p> : null}
        </Card>
        <Card title="Contribution by week" sub="the last 8 weeks, by the day the trip left"><ContributionWeeksChart weeks={r.weeks} /></Card>
      </div>
      <Card title="What to decide" sub="the most money first">
        {list.length === 0 ? <p className="py-6 text-center text-sm font-semibold text-[#1F7A4D]">{known ? "Nothing lost money in this period." : "Nothing to judge yet. Fill in the missing costs first."}</p> : <Findings list={list} />}
      </Card>
    </>
  );
}

function Findings({ list }: { list: Finding[] }) {
  return (
    <>
      <ol className="divide-y divide-[#EEF1EE]">
        {list.map((f, i) => (
          <li key={f.key} className="py-2.5 first:pt-0 last:pb-0">
            <Link href={f.href} className="group grid grid-cols-[1.25rem_1fr_auto] gap-x-2">
              <span className="text-sm font-bold tabular-nums text-[#8C1D18]">{i + 1}</span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-[#17251E] group-hover:underline">{f.title}</span>
                <span className="block text-xs text-[#5E6B63]">{f.detail}</span>
                <span className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-[#28583F]">{f.action}<ArrowRight size={12} aria-hidden data-print-hide /></span>
              </span>
              <span className="text-sm font-bold tabular-nums text-[#17251E]">{usd(f.amount)}</span>
            </Link>
          </li>
        ))}
      </ol>
      {list.length > 1 ? <p className="mt-2 text-[11px] text-[#5E6B63]">One order can be in more than one of these, so do not add them up.</p> : null}
    </>
  );
}

/** The money columns, the same in every table. Goods thrown away have a column only when there are some. */
function moneyTable(r: ProfitabilityReport) {
  const c = r.contribution;
  const thrown = Number(c.writeOff) > 0;
  const columns: Column[] = [
    { label: "Sales", kind: "money" }, { label: "Purchase cost", kind: "money" }, ...(thrown ? [{ label: "Thrown away", kind: "money" as const }] : []), { label: "Trip cost", kind: "money" },
    { label: "Contribution", kind: "money", signed: true }, { label: "Of sales", kind: "percent", empty: "No sales" },
  ];
  const cells = (x: Pick<Result, "sales" | "purchase" | "thrown" | "tripCost" | "contribution" | "percent">) => [x.sales, x.purchase, ...(thrown ? [x.thrown] : []), x.tripCost, x.contribution, x.percent];
  const share = (contribution: number, sales: number) => (sales === 0 ? null : Math.round((contribution / sales) * 1000) / 10);
  return {
    columns, cells,
    /** Where Contribution stands among these columns. */
    contributionAt: columns.findIndex((x) => x.label === "Contribution"),
    // A table with everything in it ends on the exact total, not on a sum of rounded rows that is cents away.
    whole: cells({ sales: Number(c.sales), purchase: Number(c.purchase), thrown: Number(c.writeOff), tripCost: Number(c.tripCost), contribution: Number(c.contribution), percent: share(Number(c.contribution), Number(c.sales)) }),
    part: (rows: readonly Result[]) => { const contribution = total(rows, (x) => x.contribution), sales = total(rows, (x) => x.sales); return cells({ sales, purchase: total(rows, (x) => x.purchase), thrown: total(rows, (x) => x.thrown), tripCost: total(rows, (x) => x.tripCost), contribution, percent: share(contribution, sales) }); },
  };
}
const ORDERS: Column = { label: "Orders", kind: "count" };
const BEFORE: Column = { label: "Period before", kind: "money", empty: "None", signed: true };
/** The result of the period before, as a last column; no column when nothing was known then. */
function beforeColumn(r: ProfitabilityReport, rows: readonly Result[]) {
  const map = new Map(rows.map((x) => [x.key, x.contribution]));
  const on = r.contributionBefore.completeTrips > 0;
  return { columns: on ? [BEFORE] : [], cell: (key: string) => (on ? [map.get(key) ?? null] : []) };
}

function Ranking({ r, rows, before, noun, name, href, question }: { r: ProfitabilityReport; rows: Result[]; before: Result[]; noun: string; name: string; href: (r: Result) => string; question: string }) {
  const was = beforeColumn(r, before);
  const m = moneyTable(r);
  return (
    <>
      <Card title={question} sub="contribution"><EarnersChart rows={rows} noun={noun} hrefs={Object.fromEntries(rows.map((x) => [x.key, href(x)]))} /></Card>
      <Card title={`Every ${name.toLowerCase()}`} sub="the lowest first. Click a heading to sort, a name to see its orders">
        <DataTable columns={[{ label: name, kind: "text" }, ORDERS, ...m.columns, ...was.columns]} sort={{ column: 2 + m.contributionAt, down: false }} rows={rows.map((x) => ({ key: x.key, href: href(x), cells: [x.label, x.orders, ...m.cells(x), ...was.cell(x.key)] }))} total={["Total", null, ...m.whole]} noun={noun} empty="Nothing with every cost known in this period." />
      </Card>
    </>
  );
}

function Trips({ r, link }: { r: ProfitabilityReport; link: LinkTo }) {
  const { trips, routes } = r.results;
  const was = beforeColumn(r, r.resultsBefore.routes);
  const m = moneyTable(r);
  const named = trips.map((t) => { const d = r.tripDetails.get(t.key); return { ...t, label: d?.route ? `${d.route}, ${dayLabel(d.date).slice(4, -5)}` : t.label }; });
  return (
    <>
      <Card title="Which trips make money" sub="contribution"><EarnersChart rows={named} noun="trips" hrefs={Object.fromEntries(trips.map((t) => [t.key, `/trips/${t.key}`]))} /></Card>
      <Card title="By route" sub="the lowest first">
        <DataTable columns={[{ label: "Route", kind: "text" }, { label: "Trips", kind: "count" }, ORDERS, ...m.columns, ...was.columns]} sort={{ column: 3 + m.contributionAt, down: false }} rows={routes.map((x) => ({ key: x.key, href: link("orders", { route: x.key }), note: x.key === NO_ROUTE ? "Choose the route on the trip" : undefined, cells: [x.label, x.trips, x.orders, ...m.cells(x), ...was.cell(x.key)] }))} total={["Total", trips.length, null, ...m.whole]} noun="routes" empty="No trip of this period has every cost yet." />
      </Card>
      <Card title="Every trip" sub="the lowest first. A name opens the trip">
        <DataTable
          columns={[{ label: "Trip", kind: "text" }, { label: "Left", kind: "date" }, ORDERS, ...m.columns, { label: "Km", kind: "count", empty: "Not recorded" }, { label: "Cost per km", kind: "money", empty: "Not known" }]}
          sort={{ column: 3 + m.contributionAt, down: false }}
          rows={trips.map((t) => { const d = r.tripDetails.get(t.key); return { key: t.key, href: `/trips/${t.key}`, note: [d?.route, d?.vehicle, d?.provisional ? "cash not settled yet" : null].filter(Boolean).join(", "), cells: [t.label, d?.date ?? null, t.orders, ...m.cells(t), d?.km ? Math.round(d.km) : null, d?.km ? Math.round((t.tripCost / d.km) * 100) / 100 : null] }; })}
          total={["Total", null, null, ...m.whole]} noun="trips" empty="No trip of this period has every cost yet."
        />
      </Card>
    </>
  );
}

function Products({ r, link }: { r: ProfitabilityReport; link: LinkTo }) {
  const rows = r.results.products;
  const was = beforeColumn(r, r.resultsBefore.products);
  const m = moneyTable(r);
  const href = (x: Result) => link("orders", { product: x.key });
  return (
    <>
      <Card title="Which products make money" sub="contribution"><EarnersChart rows={rows} noun="products" hrefs={Object.fromEntries(rows.map((x) => [x.key, href(x)]))} /></Card>
      <Card title="Every product" sub="the lowest first. Click a heading to sort, a name to see its orders">
        <DataTable
          columns={[{ label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "Quantity", kind: "count" }, { label: "Sells at", kind: "money", empty: "None sold" }, { label: "Buys at", kind: "money", empty: "None sold" }, ...m.columns, ...was.columns]}
          sort={{ column: 5 + m.contributionAt, down: false }}
          rows={rows.map((x) => ({ key: x.key, href: href(x), note: x.sellsAt !== null && x.purchase > x.sales ? "Sold for less than it cost" : undefined, cells: [x.label, x.unit, x.quantity, x.sellsAt, x.buysAt, ...m.cells(x), ...was.cell(x.key)] }))}
          total={["Total", null, null, null, null, ...m.whole]} noun="products" empty="Nothing with every cost known in this period."
        />
      </Card>
    </>
  );
}

function Orders({ r, sp, link }: { r: ProfitabilityReport; sp: Params; link: LinkTo }) {
  const all = r.results.orders;
  const nameOf = (rows: readonly Result[], key: string | undefined) => (key ? rows.find((x) => x.key === key)?.label : undefined);
  const chosen = [
    sp.customer ? { label: nameOf(r.results.customers, sp.customer) ?? "Unknown customer" } : null,
    sp.product ? { label: nameOf(r.results.products, sp.product) ?? "Unknown product" } : null,
    sp.route ? { label: nameOf(r.results.routes, sp.route) ?? "Unknown route" } : null,
    sp.only === "loss" ? { label: "Lost money" } : null,
  ].filter((x) => x !== null);
  const rows = all.filter((o) => (!sp.customer || o.customerId === sp.customer) && (!sp.product || o.productIds.includes(sp.product)) && (!sp.route || o.corridorKey === sp.route) && (sp.only !== "loss" || o.contribution < 0));
  const chip = (label: string, href: string, on: boolean) => <Link href={href} aria-current={on ? "true" : undefined} className={`rounded-full border px-3 py-1 text-xs font-semibold ${on ? "border-[#173D2E] bg-[#173D2E] text-white" : "border-[#D5DDD6] bg-white text-[#3D4A42] hover:bg-[#F1F6F2]"}`}>{label}</Link>;
  const keep = Object.fromEntries((["customer", "product", "route"] as const).flatMap((k) => (sp[k] ? [[k, sp[k]!]] : [])));
  const diff = r.invoiceDifferences.byOrder;
  const m = moneyTable(r);
  return (
    <Card title={chosen.length > 0 ? `Orders: ${chosen.map((x) => x.label).join(", ")}` : "Every order"} sub={`${rows.length} of ${plural(all.length, "order")}, the lowest first`}>
      <div className="mb-3 flex flex-wrap gap-1.5" data-print-hide>
        {chip("All of these", link("orders", keep), sp.only !== "loss")}
        {chip("Only those that lost money", link("orders", { ...keep, only: "loss" }), sp.only === "loss")}
        {Object.keys(keep).length > 0 ? chip("Clear the choice", link("orders"), false) : null}
      </div>
      {sp.product ? <p className="mb-2 text-xs text-[#5E6B63]">The figures are for the whole order, not only this product.</p> : null}
      <DataTable
        columns={[{ label: "Order", kind: "text" }, { label: "Customer", kind: "text" }, { label: "Trip", kind: "text" }, ...m.columns, ...(diff.size > 0 ? [{ label: "Invoice against order", kind: "money" as const, empty: "No difference found", signed: true }] : [])]}
        sort={{ column: 3 + m.contributionAt, down: false }}
        rows={rows.map((o) => ({ key: o.key, href: `/orders/${o.orderId}`, cells: [o.label, o.customer, o.tripReference, ...m.cells(o), ...(diff.size > 0 ? [diff.get(o.orderId) ?? null] : [])] }))}
        total={["Total", null, null, ...(rows.length === all.length ? m.whole : m.part(rows))]} noun="orders" empty="No order here with every cost known."
      />
    </Card>
  );
}

function Costs({ r }: { r: ProfitabilityReport }) {
  const s = r.costStructure;
  const fuel: Column[] = [{ label: "Trips", kind: "count" }, { label: "Km", kind: "count" }, { label: "Cost per km", kind: "money" }, { label: "Litres per 100 km", kind: "count", empty: "No litres recorded" }, { label: "Standard", kind: "count", empty: "Not set" }];
  const cells = (v: ProfitabilityReport["vehicles"][number]) => [v.label, v.trips, v.km || null, v.costPerKm, v.fuelL100, v.fuelStandardL100];
  return (
    <>
      <Card title="What trips cost" sub={`${usd(s.total)} on every trip of the period with a cost, also those without a result`}>
        {s.rows.length === 0 ? <p className="py-8 text-center text-sm text-[#5E6B63]">No trip cost recorded in this period.</p> : (
          <ol className="space-y-2">
            {s.rows.map((x) => (
              <li key={x.category} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 text-xs text-[#17251E] sm:grid-cols-[220px_1fr_130px]">
                <span className="font-medium">{x.category}</span>
                <span aria-hidden className="order-last col-span-2 h-3 rounded bg-[#F1F4F1] sm:order-none sm:col-span-1"><span className="block h-full rounded bg-[#B7791F]" style={{ width: `${Math.max(0.5, x.percent)}%` }} /></span>
                <span className="text-right font-bold tabular-nums">{usd(x.amount)} <span className="font-normal text-[#5E6B63]">{x.percent}%</span></span>
              </li>
            ))}
          </ol>
        )}
      </Card>
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2">
        <Card title="By truck"><DataTable columns={[{ label: "Truck", kind: "text" }, ...fuel]} rows={r.vehicles.map((v) => ({ key: v.key, cells: cells(v) }))} sort={{ column: 3, down: true }} noun="trucks" empty="No trip in this period." /></Card>
        <Card title="By driver"><DataTable columns={[{ label: "Driver", kind: "text" }, ...fuel]} rows={r.drivers.map((v) => ({ key: v.key, cells: cells(v) }))} sort={{ column: 3, down: true }} noun="drivers" empty="No trip in this period." /></Card>
      </div>
      <p className="text-[11px] text-[#5E6B63]">Cost per km only counts trips with both a distance and a cost. Litres only count settled trips where every fuel line has litres.</p>
    </>
  );
}

function Missing({ r }: { r: ProfitabilityReport }) {
  const { products, trips } = r.missing;
  if (products.length + trips.length === 0) return <Card title="Missing costs"><p className="py-8 text-center text-sm font-semibold text-[#1F7A4D]">Every trip of this period has all its costs.</p></Card>;
  return (
    <>
      <Card title="Products to complete" sub="the most sales first: each one brings trips back into the figures" more={{ href: "/routes-costs?tab=products&filter=missing", label: "Load purchase costs" }}>
        <DataTable columns={[{ label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "What is missing", kind: "text" }, { label: "Lines", kind: "count" }, { label: "Trips", kind: "count" }, { label: "Sales waiting", kind: "money" }]} rows={products.map((p) => ({ key: p.key, href: p.productId ? `/routes-costs?${new URLSearchParams({ tab: "products", q: p.product })}` : null, cells: [p.product, p.unit, p.reason, p.lines, p.trips, p.sales] }))} sort={{ column: 5, down: true }} noun="products" empty="Every product has a price and a purchase cost." />
      </Card>
      <Card title="Trips without a result">
        <DataTable columns={[{ label: "Trip", kind: "text" }, { label: "Left", kind: "date" }, { label: "Why", kind: "text" }, { label: "Sales", kind: "money" }, { label: "Known so far", kind: "money", empty: "Nothing yet" }]} rows={[...trips.map((t) => ({ key: t.tripId, href: `/trips/${t.tripId}`, cells: [t.reference, t.date, t.reason, t.sales, null] })), ...r.partial.map((t) => ({ key: t.tripId, href: `/trips/${t.tripId}`, cells: [t.reference, t.date, `${t.missingLines} of ${plural(t.lines, "line")} without a price or purchase cost`, t.sales, t.soFar] }))]} sort={{ column: 3, down: true }} noun="trips" empty="Every trip has a result." />
        {r.partial.length > 0 ? <p className="mt-2 text-[11px] text-[#5E6B63]">Known so far is only for the lines with a cost. It is not in the figures of the other tabs.</p> : null}
      </Card>
    </>
  );
}
