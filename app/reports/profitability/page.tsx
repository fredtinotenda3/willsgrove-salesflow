import Link from "next/link";
import { redirect } from "next/navigation";
import { ContributionWeeksChart, EarnersChart } from "@/components/charts/contribution";
import { DataTable, type Column } from "@/components/money/data-table";
import { StepBars } from "@/components/money/step-bars";
import { getCurrentUser } from "@/lib/auth/current-user";
import { changeOf } from "@/lib/director/overview-core";
import { dayLabel } from "@/lib/director/period";
import { formatCurrencyAmount } from "@/lib/format/currency";
import { getProfitabilityReport, resolveProfitPeriod, type ProfitabilityReport } from "@/lib/profitability/report";
import { NO_ROUTE, findings, type Result, type Tab } from "@/lib/profitability/results";
import { FindingsList, ReportCard, ReportFigures, ReportPage, chip as chipClass } from "../_components/report-page";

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

type Params = { tab?: string; from?: string; to?: string; customer?: string; product?: string; route?: string; trip?: string; only?: string };
type LinkTo = (tab: Tab, extra?: Record<string, string>) => string;

const usd = (v: number | string) => formatCurrencyAmount("USD", Number(v));
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const total = (rows: readonly Result[], of: (r: Result) => number) => Math.round(rows.reduce((s, r) => s + of(r), 0) * 100) / 100;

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
  const waiting = r.missing.products.length + r.missing.trips.length;
  return (
    <ReportPage title="Profitability" what="Trips that left" path="/reports/profitability" tabs={TABS.map((t) => (t.id === "missing" && waiting > 0 ? { ...t, label: `${t.label} (${waiting})` } : t))} tab={tab} from={period.from} to={period.to} now={now} exportHref={`/api/reports/profitability/export?from=${period.from}&to=${period.to}`}>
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
    </ReportPage>
  );
}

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
      <ReportFigures items={figures} />
      <div className="grid gap-4 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="Where the money went" sub="on trips with every cost known">
          {known ? <StepBars label="From sales to contribution" money={usd} steps={[
            { key: "sales", label: "Sales", kind: "total", tone: "sales", amount: Number(c.sales) },
            { key: "purchase", label: "Buying the goods", kind: "change", tone: "cost", amount: -Number(c.purchase) },
            ...(Number(c.writeOff) > 0 ? [{ key: "thrown", label: "Thrown away", kind: "change" as const, tone: "loss" as const, amount: -Number(c.writeOff) }] : []),
            { key: "trip", label: "Trips", kind: "change", tone: "cost", amount: -Number(c.tripCost), hint: "Cash and truck hire" },
            { key: "left", label: "Contribution", kind: "result", tone: "gain", amount: Number(c.contribution) },
          ]} /> : <p className="py-10 text-center text-sm text-[#5E6B63]">No trip of this period has every cost yet.</p>}
          {d.invoices > 0 ? <p className="mt-3 text-xs text-[#5B4A12]">On {plural(d.invoices, "invoice")} SAP charged another amount than the order prices: {usd(d.total)} in total. Contribution uses the order prices. <Link href="/insights?tab=lines&reason=price" className="font-semibold underline" data-print-hide>Compare</Link></p> : null}
        </ReportCard>
        <ReportCard title="Contribution by week" sub="the last 8 weeks, by the day the trip left"><ContributionWeeksChart weeks={r.weeks} /></ReportCard>
      </div>
      <ReportCard title="What to decide" sub="the most money first">
        {list.length === 0 ? <p className="py-6 text-center text-sm font-semibold text-[#1F7A4D]">{known ? "Nothing lost money in this period." : "Nothing to judge yet. Fill in the missing costs first."}</p> : <FindingsList list={list} money={usd} note="One order can be in more than one of these, so do not add them up." />}
      </ReportCard>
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
      <ReportCard title={question} sub="contribution"><EarnersChart rows={rows} noun={noun} hrefs={Object.fromEntries(rows.map((x) => [x.key, href(x)]))} /></ReportCard>
      <ReportCard title={`Every ${name.toLowerCase()}`} sub="the lowest first. Click a heading to sort, a name to see its orders">
        <DataTable columns={[{ label: name, kind: "text" }, ORDERS, ...m.columns, ...was.columns]} sort={{ column: 2 + m.contributionAt, down: false }} rows={rows.map((x) => ({ key: x.key, href: href(x), cells: [x.label, x.orders, ...m.cells(x), ...was.cell(x.key)] }))} total={["Total", null, ...m.whole]} noun={noun} empty="Nothing with every cost known in this period." />
      </ReportCard>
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
      <ReportCard title="Which trips make money" sub="contribution"><EarnersChart rows={named} noun="trips" hrefs={Object.fromEntries(trips.map((t) => [t.key, `/trips/${t.key}`]))} /></ReportCard>
      <ReportCard title="By route" sub="the lowest first">
        <DataTable columns={[{ label: "Route", kind: "text" }, { label: "Trips", kind: "count" }, ORDERS, ...m.columns, ...was.columns]} sort={{ column: 3 + m.contributionAt, down: false }} rows={routes.map((x) => ({ key: x.key, href: link("orders", { route: x.key }), note: x.key === NO_ROUTE ? "Choose the route on the trip" : undefined, cells: [x.label, x.trips, x.orders, ...m.cells(x), ...was.cell(x.key)] }))} total={["Total", trips.length, null, ...m.whole]} noun="routes" empty="No trip of this period has every cost yet." />
      </ReportCard>
      <ReportCard title="Every trip" sub="the lowest first. A name opens the trip">
        <DataTable
          columns={[{ label: "Trip", kind: "text" }, { label: "Left", kind: "date" }, ORDERS, ...m.columns, { label: "Km", kind: "count", empty: "Not recorded" }, { label: "Cost per km", kind: "money", empty: "Not known" }]}
          sort={{ column: 3 + m.contributionAt, down: false }}
          rows={trips.map((t) => { const d = r.tripDetails.get(t.key); return { key: t.key, href: `/trips/${t.key}`, note: [d?.route, d?.vehicle, d?.provisional ? "cash not settled yet" : null].filter(Boolean).join(", "), cells: [t.label, d?.date ?? null, t.orders, ...m.cells(t), d?.km ? Math.round(d.km) : null, d?.km ? Math.round((t.tripCost / d.km) * 100) / 100 : null] }; })}
          total={["Total", null, null, ...m.whole]} noun="trips" empty="No trip of this period has every cost yet."
        />
      </ReportCard>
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
      <ReportCard title="Which products make money" sub="contribution"><EarnersChart rows={rows} noun="products" hrefs={Object.fromEntries(rows.map((x) => [x.key, href(x)]))} /></ReportCard>
      <ReportCard title="Every product" sub="the lowest first. Click a heading to sort, a name to see its orders">
        <DataTable
          columns={[{ label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "Quantity", kind: "count" }, { label: "Sells at", kind: "money", empty: "None sold" }, { label: "Buys at", kind: "money", empty: "None sold" }, ...m.columns, ...was.columns]}
          sort={{ column: 5 + m.contributionAt, down: false }}
          rows={rows.map((x) => ({ key: x.key, href: href(x), note: x.sellsAt !== null && x.purchase > x.sales ? "Sold for less than it cost" : undefined, cells: [x.label, x.unit, x.quantity, x.sellsAt, x.buysAt, ...m.cells(x), ...was.cell(x.key)] }))}
          total={["Total", null, null, null, null, ...m.whole]} noun="products" empty="Nothing with every cost known in this period."
        />
      </ReportCard>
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
  const chip = (label: string, href: string, on: boolean) => <Link href={href} aria-current={on ? "true" : undefined} className={chipClass(on)}>{label}</Link>;
  const keep = Object.fromEntries((["customer", "product", "route"] as const).flatMap((k) => (sp[k] ? [[k, sp[k]!]] : [])));
  const diff = r.invoiceDifferences.byOrder;
  const m = moneyTable(r);
  return (
    <ReportCard title={chosen.length > 0 ? `Orders: ${chosen.map((x) => x.label).join(", ")}` : "Every order"} sub={`${rows.length} of ${plural(all.length, "order")}, the lowest first`}>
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
    </ReportCard>
  );
}

function Costs({ r }: { r: ProfitabilityReport }) {
  const s = r.costStructure;
  const fuel: Column[] = [{ label: "Trips", kind: "count" }, { label: "Km", kind: "count" }, { label: "Cost per km", kind: "money" }, { label: "Litres per 100 km", kind: "count", empty: "No litres recorded" }, { label: "Standard", kind: "count", empty: "Not set" }];
  const cells = (v: ProfitabilityReport["vehicles"][number]) => [v.label, v.trips, v.km || null, v.costPerKm, v.fuelL100, v.fuelStandardL100];
  return (
    <>
      <ReportCard title="What trips cost" sub={`${usd(s.total)} on every trip of the period with a cost, also those without a result`}>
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
      </ReportCard>
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2">
        <ReportCard title="By truck"><DataTable columns={[{ label: "Truck", kind: "text" }, ...fuel]} rows={r.vehicles.map((v) => ({ key: v.key, cells: cells(v) }))} sort={{ column: 3, down: true }} noun="trucks" empty="No trip in this period." /></ReportCard>
        <ReportCard title="By driver"><DataTable columns={[{ label: "Driver", kind: "text" }, ...fuel]} rows={r.drivers.map((v) => ({ key: v.key, cells: cells(v) }))} sort={{ column: 3, down: true }} noun="drivers" empty="No trip in this period." /></ReportCard>
      </div>
      <p className="text-[11px] text-[#5E6B63]">Cost per km only counts trips with both a distance and a cost. Litres only count settled trips where every fuel line has litres.</p>
    </>
  );
}

function Missing({ r }: { r: ProfitabilityReport }) {
  const { products, trips } = r.missing;
  if (products.length + trips.length === 0) return <ReportCard title="Missing costs"><p className="py-8 text-center text-sm font-semibold text-[#1F7A4D]">Every trip of this period has all its costs.</p></ReportCard>;
  return (
    <>
      <ReportCard title="Products to complete" sub="the most sales first: each one brings trips back into the figures" more={{ href: "/routes-costs?tab=products&filter=missing", label: "Load purchase costs" }}>
        <DataTable columns={[{ label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "What is missing", kind: "text" }, { label: "Lines", kind: "count" }, { label: "Trips", kind: "count" }, { label: "Sales waiting", kind: "money" }]} rows={products.map((p) => ({ key: p.key, href: p.productId ? `/routes-costs?${new URLSearchParams({ tab: "products", q: p.product })}` : null, cells: [p.product, p.unit, p.reason, p.lines, p.trips, p.sales] }))} sort={{ column: 5, down: true }} noun="products" empty="Every product has a price and a purchase cost." />
      </ReportCard>
      <ReportCard title="Trips without a result">
        <DataTable columns={[{ label: "Trip", kind: "text" }, { label: "Left", kind: "date" }, { label: "Why", kind: "text" }, { label: "Sales", kind: "money" }, { label: "Known so far", kind: "money", empty: "Nothing yet" }]} rows={[...trips.map((t) => ({ key: t.tripId, href: `/trips/${t.tripId}`, cells: [t.reference, t.date, t.reason, t.sales, null] })), ...r.partial.map((t) => ({ key: t.tripId, href: `/trips/${t.tripId}`, cells: [t.reference, t.date, `${t.missingLines} of ${plural(t.lines, "line")} without a price or purchase cost`, t.sales, t.soFar] }))]} sort={{ column: 3, down: true }} noun="trips" empty="Every trip has a result." />
        {r.partial.length > 0 ? <p className="mt-2 text-[11px] text-[#5E6B63]">Known so far is only for the lines with a cost. It is not in the figures of the other tabs.</p> : null}
      </ReportCard>
    </>
  );
}
