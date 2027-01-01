import Link from "next/link";
import { redirect } from "next/navigation";
import { SignedBarsChart } from "@/components/charts/contribution";
import { DeliveryOutcomesChart } from "@/components/charts/delivery-outcomes";
import { DataTable, type Column } from "@/components/money/data-table";
import { StepBars } from "@/components/money/step-bars";
import { getCurrentUser } from "@/lib/auth/current-user";
import { changeOf } from "@/lib/director/overview-core";
import { bucketDateRange } from "@/lib/lost-sales/analytics-validation";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { deliveryChoices, getDeliveryReport, parseDeliveryFilters, type DeliveryReportData, type Part } from "@/lib/trips/delivery-report";
import { DELIVERY_STATES, NO_ROUTE, OUT_LATE_DAYS, daysBetween, deliveryFindings, type CashRow, type DeliveryRow, type Tab, type TripGroup } from "@/lib/trips/delivery-report-core";
import { CASH_STATES } from "@/lib/trips/delivery-sheets";
import { TRIP_STATUS_LABELS } from "@/lib/trips/constants";
import { FindingsList, ReportCard, ReportFigures, ReportPage, chip, reportField } from "../_components/report-page";

/**
 * Milestone 96 -- did the goods arrive, and what did the trips cost. Open to all staff, like the Trips pages; trip cost
 * only with the prices permission. Whether a trip made money is on Profitability: here is how it ran.
 */
export const instant = false;

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "deliveries", label: "Deliveries" },
  { id: "trips", label: "Trips and routes" },
  { id: "costs", label: "Trip costs" },
  { id: "cash", label: "Trip cash" },
];
const PARTS: Record<Tab, Part[]> = { overview: ["deliveries", "trips", "cash", "now"], deliveries: ["deliveries"], trips: ["trips"], costs: ["trips"], cash: ["cash", "now"] };
type LinkTo = (tab: Tab, extra?: Record<string, string>) => string;
type Props = { r: DeliveryReportData; link: LinkTo; withCost: boolean; show: string };
const plural = (count: number, one: string) => `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`;
const usd = (v: number) => `${v < 0 ? "-" : ""}$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const percent = (v: number | null) => (v === null ? "Not known" : `${v}%`);
const Note = ({ children }: { children: React.ReactNode }) => <p className="rounded-lg border border-[#EAD9A8] bg-[#FFFBEF] px-4 py-2 text-xs text-[#5B4A12]">{children}</p>;
const Empty = ({ children }: { children: React.ReactNode }) => <p className="py-8 text-center text-sm text-[#5E6B63]">{children}</p>;
const Chips = ({ items }: { items: { id: string; label: string; href: string; on: boolean }[] }) => <div className="mb-3 flex flex-wrap gap-1.5" data-print-hide>{items.map((x) => <Link key={x.id} href={x.href} aria-current={x.on ? "true" : undefined} className={chip(x.on)}>{x.label}</Link>)}</div>;

export default async function TripsAndDeliveryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const sp = await searchParams;
  const get = (key: string) => { const v = sp[key]; return Array.isArray(v) ? v[0] : v; };
  const now = new Date();
  const f = parseDeliveryFilters(get, now);
  const actor = await loadPriceActor(user.id);
  const withCost = actor !== null && hasPricePermission(actor);
  const tabs = TABS.filter((t) => withCost || t.id !== "costs");
  const tab: Tab = tabs.find((t) => t.id === get("tab"))?.id ?? "overview";
  const [r, choices] = await Promise.all([getDeliveryReport(f, now, withCost, PARTS[tab]), deliveryChoices()]);
  const keep = { ...(f.routeId ? { route: f.routeId } : {}), ...(f.vehicleId ? { truck: f.vehicleId } : {}) };
  const link: LinkTo = (t, extra = {}) => `/reports/fulfilment?${new URLSearchParams({ tab: t, from: f.from, to: f.to, ...keep, ...extra })}`;
  const props: Props = { r, link, withCost, show: get("show") ?? "" };
  return (
    <ReportPage
      title="Trips and delivery" what="Goods that left" path="/reports/fulfilment" tabs={tabs} tab={tab} from={f.from} to={f.to} now={now} keep={keep}
      exportHref={`/api/reports/fulfilment/export?${new URLSearchParams({ from: f.from, to: f.to, ...keep })}`}
      filters={
        <>
          <select name="route" aria-label="Route" defaultValue={f.routeId ?? ""} className={`${reportField} max-w-44`}><option value="">All routes</option>{choices.routes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select name="truck" aria-label="Truck" defaultValue={f.vehicleId ?? ""} className={`${reportField} max-w-36`}><option value="">All trucks</option>{choices.trucks.map((c) => <option key={c.id} value={c.id}>{c.registrationNumber}</option>)}</select>
        </>
      }
    >
      {r.failed.length > 0 ? <p role="alert" className="rounded-lg bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">Could not be loaded: {r.failed.join(", ")}. Reload the page to try again.</p> : null}
      {r.deliveries?.truncated || r.trips?.truncated ? <p role="alert" className="text-xs font-semibold text-red-800">Too many to count them all. Choose fewer days.</p> : null}
      {tab === "overview" ? <Overview {...props} filtered={Object.keys(keep).length > 0} from={f.from} to={f.to} /> : null}
      {tab === "deliveries" && r.deliveries ? <Deliveries {...props} customer={get("customer") ?? ""} /> : null}
      {tab === "trips" && r.trips ? <Trips {...props} /> : null}
      {tab === "costs" && r.trips ? <Costs {...props} /> : null}
      {tab === "cash" ? <Cash {...props} /> : null}
      <p className="text-[11px] text-[#5E6B63]">By the day the goods left. Left is not delivered, and delivered is not accepted. A delivery has the day it was recorded, so recording late looks like delivering late. All money is USD.</p>
    </ReportPage>
  );
}

function Overview({ r, link, withCost, filtered, from, to }: Props & { filtered: boolean; from: string; to: string }) {
  const { deliveries: d, trips: t, cash: c, open } = r;
  const none = "Not loaded";
  // Planned trips and unsettled cash are for all trucks, so they are left out when one route or truck is chosen.
  const list = deliveryFindings(d, t, c, filtered ? null : open, filtered ? null : r.planned, link);
  const period = d && d.points.length > 1 ? (d.points[0]!.bucket.length === 7 ? "month" : daysBetween(d.points[0]!.bucket, d.points[1]!.bucket) > 1 ? "week" : "day") : "day";
  return (
    <>
      <ReportFigures items={[
        { label: "Trips", value: t ? t.all.trips.toLocaleString("en-US") : none, change: t ? changeOf(t.all.trips, t.before.trips, { up: "plain" }) : null, detail: t ? `${plural(t.all.orders, "order")}, ${plural(t.all.drops, "drop")}` : "", href: link("trips") },
        { label: "Delivered", value: d ? `${d.delivered} of ${d.left}` : none, detail: d ? (d.out === 0 ? "Every order that left" : `${plural(d.out, "order")} with no delivery recorded`) : "", href: link("deliveries", d && d.out > 0 ? { show: "out" } : {}) },
        { label: "On the day asked for", value: d ? percent(d.onTimePercent) : none, change: d && d.onTimePercent !== null && d.before.onTimePercent !== null ? changeOf(d.onTimePercent, d.before.onTimePercent, { up: "good", points: true }) : null, detail: d ? `${d.onTime} of ${plural(d.dated, "order")} with a day` : "", href: link("deliveries", { show: "late" }) },
        { label: "Accepted in full", value: d ? percent(d.fullPercent) : none, change: d && d.fullPercent !== null && d.before.fullPercent !== null ? changeOf(d.fullPercent, d.before.fullPercent, { up: "good", points: true }) : null, detail: d ? `${usd(d.rejected)} came back` : "", href: link("deliveries", { show: "back" }) },
        withCost
          ? { label: "Trip cost per $100 of goods", value: t ? (t.all.costPer100 === null ? "Not known" : usd(t.all.costPer100)) : none, change: t ? changeOf(t.all.costPer100, t.before.costPer100, { up: "plain" }) : null, detail: t ? `On ${t.all.counted} of ${plural(t.all.trips, "trip")} with a cost` : "", href: link("costs") }
          : { label: "Cash not settled now", value: open ? plural(open.trips, "trip") : none, detail: open ? `${open.late} late` : "", href: link("cash") },
      ]} />
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="What to decide" sub="the most money first">
          {list.length === 0 ? <p className="py-8 text-center text-sm font-semibold text-[#1F7A4D]">Nothing needs a decision here.</p> : <FindingsList list={list.slice(0, 5)} money={usd} note={`Goods and cash are different things. Do not add them up.${list.length > 5 ? ` ${list.length - 5} smaller not shown.` : ""}`} />}
        </ReportCard>
        {d ? (
          <ReportCard title="How deliveries ended" sub="orders, by the day they left">
            {d.left === 0 ? <Empty>Nothing left in these dates.</Empty> : <DeliveryOutcomesChart points={d.points} hrefs={d.points.map((p) => { const b = bucketDateRange(p.bucket, period); return link("deliveries", { from: b.dateFrom < from ? from : b.dateFrom, to: b.dateTo > to ? to : b.dateTo }); })} />}
          </ReportCard>
        ) : null}
      </div>
    </>
  );
}

function Deliveries({ r, link, show, customer }: Props & { customer: string }) {
  const d = r.deliveries!;
  if (d.left === 0) return <ReportCard title="Deliveries"><Empty>Nothing left in these dates.</Empty></ReportCard>;
  const views: { id: string; label: string; is: (x: DeliveryRow) => boolean }[] = [
    { id: "", label: "All", is: () => true },
    { id: "out", label: "No delivery recorded", is: (x) => x.state === "out" },
    { id: "overdue", label: `For more than ${OUT_LATE_DAYS} days`, is: (x) => x.state === "out" && x.overdue },
    { id: "late", label: "After the day asked for", is: (x) => x.onTime === false },
    { id: "back", label: "Goods came back", is: (x) => x.state === "part" || x.state === "refused" },
    { id: "notrip", label: "Without a trip", is: (x) => x.tripId === null },
  ];
  const view = views.find((v) => v.id === show) ?? views[0]!;
  const name = d.customers.find((c) => c.key === customer)?.label;
  const pool = name ? d.rows.filter((x) => x.customerId === customer) : d.rows;
  const rows = pool.filter(view.is);
  const keep: Record<string, string> = name ? { customer } : {};
  return (
    <>
      {d.overdue > 0 ? <Note>{plural(d.overdue, "order")} left more than {OUT_LATE_DAYS} days ago and nobody recorded the delivery. The figures below do not count {d.overdue === 1 ? "it" : "them"} as delivered. <Link href={link("deliveries", { show: "overdue" })} className="font-semibold underline" data-print-hide>See them</Link></Note> : null}
      <ReportCard title="How long until the delivery was recorded" sub={`on ${plural(d.delivered, "delivery").replace("deliverys", "deliveries")}`}>
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[#E8EBE6] bg-[#E8ECE8] sm:grid-cols-4">
          {d.speeds.map((s, i) => <div key={s.key} className="bg-white px-4 py-3"><dt className="text-[11px] font-semibold text-[#5E6B63]">{s.name}</dt><dd className={`mt-0.5 text-lg font-bold tabular-nums ${i === 3 && s.deliveries > 0 ? "text-red-800" : "text-[#17251E]"}`}>{s.deliveries}</dd></div>)}
        </dl>
      </ReportCard>
      <ReportCard title="Every customer" sub="click a heading to sort, a name to see its deliveries">
        <DataTable noun="customers" empty="No customer." sort={{ column: 1, down: true }}
          columns={[{ label: "Customer", kind: "text" }, { label: "Orders left", kind: "count" }, { label: "Delivered", kind: "count" }, { label: "On the day asked for", kind: "percent" }, { label: "Accepted in full", kind: "percent" }, { label: "Value", kind: "money" }, { label: "Came back", kind: "money" }]}
          rows={d.customers.map((c) => ({ key: c.key, href: `${link("deliveries", { customer: c.key })}#rows`, cells: [c.label, c.left, c.delivered, c.onTimePercent, c.fullPercent, c.value, c.rejected] }))} total={["Total", d.left, d.delivered, d.onTimePercent, d.fullPercent, d.value, d.rejected]} />
      </ReportCard>
      <div id="rows">
        <ReportCard title={name ? `Deliveries to ${name}` : "Every delivery"} sub="a name opens the order" more={name ? { href: link("deliveries"), label: "All customers" } : undefined}>
          <Chips items={views.filter((v) => v.id === "" || v === view || pool.some(v.is)).map((v) => ({ id: v.id, label: `${v.label} (${pool.filter(v.is).length})`, href: `${link("deliveries", { ...keep, ...(v.id ? { show: v.id } : {}) })}#rows`, on: v === view }))} />
          <DataTable noun="orders" empty="No order here."
            columns={[{ label: "Order", kind: "text" }, { label: "Customer", kind: "text" }, { label: "Trip", kind: "text", empty: "No trip" }, { label: "Left", kind: "date" }, { label: "Asked for", kind: "date", empty: "No day" }, { label: "Recorded", kind: "date", empty: "Not yet" }, { label: "Result", kind: "text" }, { label: "Value", kind: "money" }, { label: "Came back", kind: "money", empty: "Not known" }]}
            rows={rows.map((x) => ({ key: x.id, href: `/orders/${x.orderId}`, cells: [x.reference, x.customer, x.tripReference, x.left, x.asked, x.recorded, DELIVERY_STATES[x.state], x.value, x.rejected] }))} />
          {d.unvalued > 0 ? <p className="mt-2 text-[11px] text-[#5E6B63]">{plural(d.unvalued, "order")} in another currency or with a line without a price, not in the values.</p> : null}
        </ReportCard>
      </div>
    </>
  );
}

const TRIPS: Column = { label: "Trips", kind: "count" };
const COST_COLUMNS: Column[] = [{ label: "Trip cost", kind: "money" }, { label: "Cost per drop", kind: "money" }, { label: "Cost per $100", kind: "money" }];
const costCells = (g: TripGroup) => [g.cost, g.costPerDrop, g.costPer100];

function Trips({ r, link, withCost, show }: Props) {
  const t = r.trips!;
  if (t.all.trips === 0) return <ReportCard title="Trips"><Empty>No trip left in these dates.</Empty></ReportCard>;
  const load: Column[] = [TRIPS, { label: "Orders per trip", kind: "count" }, { label: "Drops", kind: "count" }, { label: "Value per trip", kind: "money" }];
  const cells = (g: TripGroup) => [g.label, g.trips, g.ordersPerTrip, g.drops, g.valuePerTrip, ...(withCost ? costCells(g) : [])];
  const views = [{ id: "", label: "All", rows: t.rows }, { id: "single", label: "One drop only", rows: t.rows.filter((x) => x.drops === 1) }, ...(withCost ? [{ id: "nocost", label: "No cost recorded", rows: t.rows.filter((x) => x.cost === null) }] : [])];
  const view = views.find((v) => v.id === show) ?? views[0]!;
  const dear = t.routes.filter((x) => x.costPer100 !== null && x.key !== NO_ROUTE);
  return (
    <>
      {withCost && t.noCost > 0 ? <Note>{plural(t.noCost, "trip")} {t.noCost === 1 ? "has" : "have"} no cost recorded. Cost figures leave {t.noCost === 1 ? "it" : "them"} out. <Link href={link("trips", { show: "nocost" })} className="font-semibold underline" data-print-hide>See them</Link></Note> : null}
      {withCost && dear.length > 1 ? <ReportCard title="Which routes are dear to serve" sub="trip cost for each $100 of goods carried"><SignedBarsChart pick="largest" tone="loss" what="Trip cost per $100" noun="routes" empty="No route has a cost." rows={dear.sort((a, b) => b.costPer100! - a.costPer100!).map((x) => ({ key: x.key, label: x.label, value: x.costPer100!, href: link("trips", { route: x.key }), tip: [{ name: "Trip cost", value: usd(x.cost!) }, { name: "Cost per drop", value: x.costPerDrop === null ? "Not known" : usd(x.costPerDrop) }], note: `On ${x.counted} of ${plural(x.trips, "trip")}` }))} /></ReportCard> : null}
      <ReportCard title="By route" sub="a name shows only that route">
        <DataTable noun="routes" empty="No route." sort={{ column: 1, down: true }} columns={[{ label: "Route", kind: "text" }, ...load, ...(withCost ? COST_COLUMNS : [])]}
          rows={t.routes.map((x) => ({ key: x.key, href: x.key === NO_ROUTE ? null : link("trips", { route: x.key }), note: x.key === NO_ROUTE ? "Choose the route on the trip" : undefined, cells: cells(x) }))} total={["Total", ...cells(t.all).slice(1)]} />
      </ReportCard>
      <ReportCard title={view.id === "" ? "Every trip" : view.label} sub="a name opens the trip" more={withCost ? { href: `/reports/profitability?tab=trips`, label: "Which trips make money" } : undefined}>
        <Chips items={views.filter((v) => v.id === "" || v === view || v.rows.length > 0).map((v) => ({ id: v.id, label: `${v.label} (${v.rows.length})`, href: link("trips", v.id ? { show: v.id } : {}), on: v === view }))} />
        <DataTable noun="trips" empty="No trip here." sort={{ column: 1, down: true }}
          columns={[{ label: "Trip", kind: "text" }, { label: "Left", kind: "date" }, { label: "Truck", kind: "text" }, { label: "Driver", kind: "text" }, { label: "Orders", kind: "count" }, { label: "Drops", kind: "count" }, { label: "Value", kind: "money" }, ...(withCost ? [{ label: "Trip cost", kind: "money" as const, empty: "Not recorded" }, { label: "Cost per $100", kind: "money" as const }] : []), { label: "Km", kind: "count", empty: "Not recorded" }]}
          rows={view.rows.map((x) => ({ key: x.tripId, href: `/trips/${x.tripId}`, note: [x.route ?? "No route", withCost && x.cost !== null && x.provisional ? "cost not final" : null].filter(Boolean).join(", "), cells: [x.reference, x.left, x.truck, x.driver, x.orders, x.drops, x.value, ...(withCost ? [x.cost, x.cost === null || !x.valueComplete || x.value === 0 ? null : Math.round((x.cost / x.value) * 10000) / 100] : []), x.km === null ? null : Math.round(x.km)] }))} />
      </ReportCard>
    </>
  );
}

function Costs({ r }: Props) {
  const t = r.trips!;
  const s = t.costs;
  if (!s || t.all.trips === 0) return <ReportCard title="Trip costs"><Empty>No trip left in these dates.</Empty></ReportCard>;
  const columns: Column[] = [TRIPS, ...COST_COLUMNS, { label: "Km", kind: "count", empty: "Not recorded" }, { label: "Cost per km", kind: "money" }, { label: "Litres per 100 km", kind: "count", empty: "No litres" }, { label: "Standard", kind: "count", empty: "Not set" }];
  const cells = (g: TripGroup) => [g.trips, ...costCells(g), g.km || null, g.costPerKm, g.fuelL100, g.fuelStandardL100];
  const owners = t.owners.filter((o) => o.key !== "unknown");
  return (
    <>
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="What trips cost" sub={`${usd(s.total)} on ${plural(t.all.trips - t.noCost, "trip")} with a cost`}>
          {s.rows.length === 0 ? <Empty>No trip cost recorded.</Empty> : (
            <ol className="space-y-2">
              {s.rows.map((x) => (
                <li key={x.category} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 text-xs text-[#17251E] sm:grid-cols-[170px_1fr_120px]">
                  <span className="font-medium">{x.category}</span>
                  <span aria-hidden className="order-last col-span-2 h-3 rounded bg-[#F1F4F1] sm:order-none sm:col-span-1"><span className="block h-full rounded bg-[#B7791F]" style={{ width: `${Math.max(0.5, x.percent)}%` }} /></span>
                  <span className="text-right font-bold tabular-nums">{usd(x.amount)} <span className="font-normal text-[#5E6B63]">{x.percent}%</span></span>
                </li>
              ))}
            </ol>
          )}
        </ReportCard>
        <ReportCard title="Our trucks or hired ones" sub="only the trip: repairs, tyres and insurance of our trucks are not in it">
          <DataTable columns={[{ label: "Trucks", kind: "text" }, TRIPS, ...COST_COLUMNS]} rows={t.owners.map((o) => ({ key: o.key, note: o.key === "unknown" ? "Say on the trip if the truck is hired" : undefined, cells: [o.label, o.trips, ...costCells(o)] }))} noun="groups" empty="No trip." />
          {owners.length < 2 ? <p className="mt-2 text-[11px] text-[#5E6B63]">Nothing to compare: these dates do not have both.</p> : null}
        </ReportCard>
      </div>
      <ReportCard title="By truck"><DataTable columns={[{ label: "Truck", kind: "text" }, ...columns]} rows={t.trucks.map((v) => ({ key: v.key, note: v.hired === null ? "not said whose" : v.hired ? "hired" : "ours", cells: [v.label, ...cells(v)] }))} sort={{ column: 2, down: true }} noun="trucks" empty="No trip." /></ReportCard>
      <ReportCard title="By driver"><DataTable columns={[{ label: "Driver", kind: "text" }, ...columns]} rows={t.drivers.map((v) => ({ key: v.key, cells: [v.label, ...cells(v)] }))} sort={{ column: 2, down: true }} noun="drivers" empty="No trip." /></ReportCard>
      <p className="text-[11px] text-[#5E6B63]">Cost per drop and per $100 use trips with a cost and every price; cost per km, trips with a cost and a distance. Litres only count settled trips where every fuel line has litres.</p>
    </>
  );
}

function Cash({ r, link, show }: Props) {
  const { cash: c, open } = r;
  const s = c?.settled;
  const views: { id: string; label: string; is: (x: CashRow) => boolean }[] = [
    { id: "", label: "All", is: () => true },
    { id: "difference", label: "Does not balance", is: (x) => x.difference !== null && x.difference !== 0 },
    { id: "unlisted", label: "Spend not written down", is: (x) => x.state === "unlisted" },
    { id: "noreceipt", label: "Without a receipt", is: (x) => x.noReceipt > 0 },
    { id: "open", label: "Not settled", is: (x) => x.state === "open" },
  ];
  const view = views.find((v) => v.id === show) ?? views[0]!;
  const change = (key: string, label: string, amount: number, tone: "cost" | "loss" | "sales" | "gain") => (amount === 0 ? [] : [{ key, label, kind: "change" as const, tone, amount }]);
  return (
    <>
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        {open ? (
          <ReportCard title="Cash not settled now" sub={open.trips === 0 ? "any date" : `any date, late ${open.dueHours === 0 ? "as soon as" : `${plural(open.dueHours, "hour")} after`} the truck is back`}>
            <DataTable pageSize={8} noun="trips" empty="Every trip with cash is settled."
              columns={[{ label: "Trip", kind: "text" }, { label: "Driver", kind: "text" }, { label: "Stage", kind: "text" }, { label: "Cash given", kind: "text" }, { label: "Days", kind: "count" }]}
              rows={open.rows.map((x) => ({ key: x.tripId, href: `/trips/${x.tripId}`, note: x.overdue ? "Late" : undefined, cells: [x.reference, x.driverName, TRIP_STATUS_LABELS[x.status], x.issued.map((i) => (i.currency === "USD" ? usd(Number(i.amount)) : `${i.currency} ${i.amount}`)).join(", "), x.ageHours === null ? null : Math.floor(x.ageHours / 24)] }))} />
          </ReportCard>
        ) : null}
        {s ? (
          <ReportCard title="Where the cash went" sub={`${plural(s.trips, "settled trip")} of these dates`}>
            {s.trips === 0 ? <Empty>No trip of these dates is settled yet.</Empty> : (
              <StepBars label="From cash given to cash not accounted for" money={usd} steps={[
                { key: "given", label: "Given to the crew", kind: "total", tone: "sales", amount: s.given }, ...change("paid", "Crew paid themselves", s.crewPaid, "gain"),
                ...change("returned", "Brought back", -s.returned, "sales"), ...change("receipt", "Spent, with a receipt", -s.withReceipt, "gain"), ...change("none", "Spent, no receipt", -s.withoutReceipt, "cost"), ...change("unlisted", "Spend not written down", -s.unlisted, "cost"),
                { key: "missing", label: "Not accounted for", kind: "result", tone: "loss", amount: s.missing },
              ]} />
            )}
            {c!.otherCurrency > 0 ? <p className="mt-3 text-xs text-[#5E6B63]">{plural(c!.otherCurrency, "trip")} with cash in another currency, not counted here.</p> : null}
          </ReportCard>
        ) : null}
      </div>
      {c ? (
        <ReportCard title={view.id === "" ? "Every trip with cash" : view.label} sub="the biggest difference first. A name opens the trip">
          <Chips items={views.filter((v) => v.id === "" || v === view || c.rows.some(v.is)).map((v) => ({ id: v.id, label: `${v.label} (${c.rows.filter(v.is).length})`, href: link("cash", v.id ? { show: v.id } : {}), on: v === view }))} />
          <DataTable noun="trips" empty="No trip here."
            columns={[{ label: "Trip", kind: "text" }, { label: "Left", kind: "date" }, { label: "Driver", kind: "text" }, { label: "State", kind: "text" }, { label: "Given", kind: "money" }, { label: "Spent", kind: "money", empty: "Not known" }, { label: "Without a receipt", kind: "money", empty: "Not known" }, { label: "Brought back", kind: "money", empty: "Not known" }, { label: "Not accounted for", kind: "money", empty: "Not known" }]}
            rows={c.rows.filter(view.is).map((x) => ({ key: x.tripId, href: `/trips/${x.tripId}`, cells: [x.reference, x.left, x.driver, CASH_STATES[x.state], x.given, x.state === "listed" ? x.spent : null, x.state === "listed" ? x.noReceipt : null, x.settled ? x.returned : null, x.difference] }))} />
          <p className="mt-2 text-[11px] text-[#5E6B63]">Below zero: the crew spent more than they were given. Fuel on the company account is not cash and is not here.</p>
        </ReportCard>
      ) : null}
    </>
  );
}
