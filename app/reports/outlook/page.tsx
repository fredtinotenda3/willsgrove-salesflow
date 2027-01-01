import Link from "next/link";
import { redirect } from "next/navigation";
import { SignedBarsChart } from "@/components/charts/contribution";
import { ForecastChart, type ForecastChartPoint } from "@/components/charts/forecast";
import { DataTable } from "@/components/money/data-table";
import { StepBars } from "@/components/money/step-bars";
import { getCurrentUser } from "@/lib/auth/current-user";
import { ACTION_STATUS_LABELS, actionKey } from "@/lib/management-intelligence/action-state";
import { listAssignableUsers, listTrackedActions, type TrackedAction } from "@/lib/management-intelligence/actions";
import { getAllIntelligence } from "@/lib/management-intelligence/queries";
import { STANDING_LABELS, addDays, dayLabel, mondayOf, type ChangeRow } from "@/lib/outlook/analysis";
import { getBusinessOutlook, type BusinessOutlook } from "@/lib/outlook/queries";
import { CONFIDENCE_LABELS, METHOD_LABELS, NEXT_WEEK } from "@/lib/outlook/stats";
import { ReportCard, ReportFigures, ReportPage, chip, reportField } from "../_components/report-page";
import { AdviceList, type Assignee } from "./_components/advice";

/**
 * Milestone 97 -- what is likely to come, and what to do about it. The forecast and its rules are those of M71
 * (lib/outlook); the Actions tab is the former Action Centre, with the findings of every rule in one list. Managers only.
 */
export const instant = false;

type Tab = "overview" | "products" | "customers" | "change" | "actions";
const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "products", label: "What to buy" },
  { id: "customers", label: "Customers" },
  { id: "change", label: "Why sales changed" },
  { id: "actions", label: "Actions" },
];
type LinkTo = (tab: Tab, extra?: Record<string, string>) => string;
type Money = (v: number) => string;
type Props = { d: BusinessOutlook; link: LinkTo; money: Money };
const short = (iso: string) => dayLabel(iso).replace(/ \d{4}$/, "");
const plural = (count: number, one: string) => `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`;
const Empty = ({ children }: { children: React.ReactNode }) => <p className="py-8 text-center text-sm text-[#5E6B63]">{children}</p>;

export default async function OutlookPage({ searchParams }: { searchParams: Promise<{ currency?: string; tab?: string; show?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const sp = await searchParams;
  const now = new Date();
  const currency = sp.currency === "ZWG" ? "ZWG" : "USD";
  const tab: Tab = TABS.find((t) => t.id === sp.tab)?.id ?? "overview";
  const keep: Record<string, string> = currency === "USD" ? {} : { currency };
  const link: LinkTo = (t, extra = {}) => `/reports/outlook?${new URLSearchParams({ tab: t, ...keep, ...extra })}`;
  const money: Money = (v) => `${v < 0 ? "-" : ""}${currency === "USD" ? "$" : `${currency} `}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const loaded = await Promise.all([
    tab === "actions" ? null : getBusinessOutlook(currency, now), tab === "actions" ? getAllIntelligence() : null,
    tab === "actions" || tab === "overview" ? listTrackedActions() : [], tab === "actions" || tab === "overview" ? listAssignableUsers() : [],
  ]).catch((error) => { console.error("Forecast and advice failed:", error); return null; });
  const [d, all, tracked, assignees] = loaded ?? [null, null, [], []];
  return (
    <ReportPage
      title="Forecast and advice" what={tab === "actions" ? "From the records of the last 30 days, and the forecast" : d ? `From records since ${dayLabel(d.from)}` : "Not loaded"} sub={tab === "actions" ? undefined : "Forecasts are estimates, not promises"} path="/reports/outlook" tabs={TABS} tab={tab} now={now}
      exportHref={`/api/reports/outlook/export?currency=${currency}`}
      filters={tab === "actions" ? undefined : <select name="currency" aria-label="Currency" defaultValue={currency} className={reportField}><option>USD</option><option>ZWG</option></select>} keep={keep}
    >
      {!loaded ? <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm font-semibold text-red-800">These figures could not be loaded. Try again.</p> : null}
      {d?.staleInvoices ? <p role="alert" className="rounded-lg border border-[#EAD9A8] bg-[#FFFBEF] px-4 py-2 text-xs text-[#5B4A12]">{d.staleInvoices} <Link href="/invoice-reconciliation/uploads" className="font-semibold underline" data-print-hide>Upload invoices</Link></p> : null}
      {d?.staleOrders ? <p role="alert" className="rounded-lg border border-[#EAD9A8] bg-[#FFFBEF] px-4 py-2 text-xs text-[#5B4A12]">{d.staleOrders}</p> : null}
      {d?.truncated ? <p role="alert" className="text-xs font-semibold text-red-800">Too many records to read at once. The oldest weeks are left out, so nothing is forecast.</p> : null}
      {d && tab === "overview" ? <Overview d={d} link={link} money={money} tracked={tracked} assignees={assignees} /> : null}
      {d && tab === "products" ? <Products d={d} link={link} money={money} /> : null}
      {d && tab === "customers" ? <Customers d={d} link={link} money={money} show={sp.show ?? ""} /> : null}
      {d && tab === "change" ? <Change d={d} link={link} money={money} /> : null}
      {all ? <Actions all={all} tracked={tracked} assignees={assignees} show={sp.show ?? ""} link={link} /> : null}
    </ReportPage>
  );
}

function Overview({ d, link, money, tracked, assignees }: Props & { tracked: TrackedAction[]; assignees: Assignee[] }) {
  const f = d.sales.forecast;
  const thisWeek = mondayOf(d.today);
  const last = d.sales.weeks.at(-1);
  // The dashed line starts at the last invoiced week, so that it does not hang in the air.
  const points: ForecastChartPoint[] = d.sales.weeks.map((w, i) => ({ label: short(w.week), actual: w.amount, expected: f.ok && i === d.sales.weeks.length - 1 ? w.amount : null, range: f.ok && i === d.sales.weeks.length - 1 ? [w.amount, w.amount] : null }));
  if (f.ok && last) f.points.forEach((p, i) => points.push({ label: short(addDays(thisWeek, 7 * i)), actual: null, expected: p.expected, range: [p.low, p.high] }));
  const short8 = d.products.filter((p) => (p.expectedMissing ?? 0) > 0);
  const known = d.products.some((p) => p.forecast.ok && p.missingRate !== null);
  const priced = short8.filter((p) => p.missingValue !== null);
  const attention = d.customers.filter((c) => c.standing === "ATTENTION");
  const done = new Set(tracked.filter((t) => t.status === "COMPLETED" || t.status === "DISMISSED").map((t) => t.findingKey));
  const list = d.intelligence.findings.filter((x) => !done.has(actionKey(x.reportId, x.key)));
  return (
    <>
      <ReportFigures items={[
        { label: "This week, expected", value: f.ok ? money(f.points[0]!.expected) : "Not known", detail: f.ok ? `Likely ${money(f.points[0]!.low)} to ${money(f.points[0]!.high)}` : "See below why", href: "#forecast" },
        { label: "This week and the next 3", value: f.ok ? money(f.total.expected) : "Not known", detail: !f.ok ? "See below why" : f.total.low === null ? "Too few weeks for a range" : `Likely ${money(f.total.low)} to ${money(f.total.high!)}`, href: "#forecast" },
        { label: "Last 4 weeks against the 4 before", value: d.change?.percent == null ? "Not known" : `${d.change.percent > 0 ? "+" : ""}${d.change.percent}%`, detail: d.change ? money(d.change.change) : "Needs 8 complete weeks", href: link("change") },
        { label: "Likely short next week", value: priced.length > 0 ? money(priced.reduce((s, p) => s + p.missingValue!, 0)) : short8.length > 0 ? plural(short8.length, "product") : known ? "Nothing" : "Not known", detail: short8.length > 0 ? plural(short8.length, "product") : known ? "From the records" : "Needs more weeks of orders", href: link("products") },
        { label: "Customers who need attention", value: d.customers.length === 0 ? "Not known" : String(attention.length), detail: d.customers.length === 0 ? "" : `of ${d.customers.length}`, href: link("customers", { show: "ATTENTION" }) },
      ]} />
      <div id="forecast">
        <ReportCard title="Invoiced sales by week" sub="SAP invoices before VAT, complete weeks, then what to expect">
          {d.sales.weeks.length === 0 ? <Empty>No complete week with a SAP invoice in {d.currency}.</Empty> : <ForecastChart points={points} currency={d.currency} />}
          <p className="mt-2 text-[11px] text-[#5E6B63]">{f.ok ? `${CONFIDENCE_LABELS[f.confidence]} confidence: tried on ${f.tests} past weeks, it missed by ${f.missPercent}% on average. Method: ${METHOD_LABELS[f.method]}, because it missed least.` : `No forecast: ${f.reason}`}{d.sales.notProven > 0 ? ` ${plural(d.sales.notProven, "invoice")} left out: SAP does not show whether ${d.sales.notProven === 1 ? "it includes" : "they include"} VAT.` : ""}</p>
        </ReportCard>
      </div>
      <ReportCard title="What to do" sub="the most urgent first. Open one for the records and to give it to somebody" more={{ href: link("actions"), label: "All actions" }}>
        {d.currency !== "USD" ? <Empty>Advice uses the USD figures. Choose USD to see it.</Empty> : list.length === 0 ? <Empty>Nothing in the records calls for action now.</Empty> : <AdviceList findings={list.slice(0, 5)} tracked={tracked} assignees={assignees} />}
        {d.currency === "USD" && d.intelligence.insufficientEvidence.length > 0 ? <p className="mt-2 text-[11px] text-[#5E6B63]">No advice on some points: {d.intelligence.insufficientEvidence.join(" ")}</p> : null}
      </ReportCard>
    </>
  );
}

function Products({ d, money }: Props) {
  const week = short(addDays(mondayOf(d.today), 7));
  const at = (p: BusinessOutlook["products"][number]) => (p.forecast.ok ? p.forecast.points[NEXT_WEEK]! : null);
  const known = d.products.some((p) => p.forecast.ok && p.missingRate !== null);
  const risk = d.products.filter((p) => (p.missingValue ?? 0) > 0).sort((a, b) => b.missingValue! - a.missingValue!);
  if (d.products.length === 0) return <ReportCard title="What to buy"><Empty>No products to show. {d.staleOrders ?? ""}</Empty></ReportCard>;
  return (
    <>
      <ReportCard title="Where we will probably run short" sub={`sales at risk in the week of ${week}, if supply stays as it was`}>
        <SignedBarsChart pick="largest" tone="loss" what="Sales at risk" noun="products" currency={d.currency} empty={known ? "No shortage is expected from the records." : "Not known yet. A forecast needs more weeks of orders compared with their invoices."} rows={risk.map((p) => ({ key: p.key, label: p.name, value: p.missingValue!, tip: [{ name: "Expected order", value: `${at(p)!.expected.toLocaleString("en-US")} ${p.unit}` }, { name: "Likely missing", value: `${p.expectedMissing!.toLocaleString("en-US")} ${p.unit}` }, { name: "At risk", value: money(p.missingValue!) }], note: `Usually ${Math.round(p.missingRate! * 100)}% is missing` }))} />
      </ReportCard>
      <ReportCard title="What customers will probably order next week" sub={`week of ${week}. Buy for the shortage first`}>
        <DataTable currency={d.currency} noun="products" empty="No product." sort={{ column: 7, down: true }}
          columns={[{ label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "Last week", kind: "count" }, { label: "Expected", kind: "count", empty: "Too few weeks" }, { label: "Likely between", kind: "text", empty: "Not known" }, { label: "Usually missing", kind: "percent", empty: "Too few orders" }, { label: "Likely missing", kind: "count" }, { label: "Its value", kind: "money", empty: "Not known" }, { label: "Confidence", kind: "text", empty: "None" }]}
          rows={d.products.map((p) => { const n = at(p); return { key: p.key, cells: [p.name, p.unit, p.lastWeek, n?.expected ?? null, n ? `${n.low.toLocaleString("en-US")} and ${n.high.toLocaleString("en-US")}` : null, p.missingRate === null ? null : Math.round(p.missingRate * 100), p.expectedMissing, p.missingValue, p.forecast.ok ? CONFIDENCE_LABELS[p.forecast.confidence] : null] }; })} />
        <p className="mt-2 text-[11px] text-[#5E6B63]">From orders of past weeks: holidays, promotions and new customers are not known here. Stock in hand is not taken off.</p>
      </ReportCard>
    </>
  );
}

function Customers({ d, link, money, show }: Props & { show: string }) {
  if (d.customers.length === 0) return <ReportCard title="Customers"><Empty>Not shown until orders and invoices are up to date.</Empty></ReportCard>;
  const views = [{ id: "", label: "All", rows: d.customers }, ...(["ATTENTION", "GOOD", "FEW"] as const).map((s) => ({ id: s as string, label: STANDING_LABELS[s], rows: d.customers.filter((c) => c.standing === s) }))];
  const view = views.find((v) => v.id === show) ?? views[0]!;
  const dep = d.dependence;
  return (
    <>
      <ReportCard title="How each customer is doing" sub="orders, supply, claims and invoices of the last 26 weeks. A name opens the customer">
        <div className="mb-3 flex flex-wrap gap-1.5" data-print-hide>{views.map((v) => <Link key={v.id} href={link("customers", v.id ? { show: v.id } : {})} aria-current={v === view ? "true" : undefined} className={chip(v === view)}>{v.label} ({v.rows.length})</Link>)}</div>
        <DataTable currency={d.currency} noun="customers" empty="No customer here."
          columns={[{ label: "Customer", kind: "text" }, { label: "Standing", kind: "text" }, { label: "Last order", kind: "date" }, { label: "Usual days between", kind: "count", empty: "Too few orders" }, { label: "Not supplied", kind: "percent", empty: "Not known" }, { label: "Claims", kind: "count" }, { label: "Invoiced, 8 weeks", kind: "money" }, { label: "8 weeks before", kind: "money", empty: "Not known" }]}
          rows={view.rows.map((c) => ({ key: c.customerId, href: `/customers/${c.customerId}`, note: c.reasons.join(". ") || undefined, cells: [c.name, STANDING_LABELS[c.standing], c.lastOrder, c.usualGap, c.missingPercent, c.claims, c.recent, c.earlier] }))} />
      </ReportCard>
      <ReportCard title="How much depends on a few" sub="share of invoiced sales, last 13 weeks">
        {!dep ? <Empty>No invoiced sales in the last 13 weeks.</Empty> : (
          <>
            <DataTable currency={d.currency} noun="customers" empty="No customer." columns={[{ label: "Customer", kind: "text" }, { label: "Invoiced", kind: "money" }, { label: "Share", kind: "percent" }]} rows={dep.top.map((t) => ({ key: t.customerId ?? t.name, href: t.customerId ? `/customers/${t.customerId}` : null, cells: [t.name, t.net, t.share] }))} />
            <p className="mt-2 text-[11px] text-[#5E6B63]">These {dep.top.length} are {dep.topFiveShare}% of sales from {plural(dep.customers, "customer")}. Branches of one chain count separately.{dep.unmatched > 0 ? ` ${money(dep.unmatched)} more is on invoices that are not matched to a customer.` : ""}</p>
          </>
        )}
      </ReportCard>
    </>
  );
}

function Change({ d, money }: Props) {
  const c = d.change;
  const table = (rows: ChangeRow[], name: string) => <DataTable currency={d.currency} noun={`${name.toLowerCase()}s`} pageSize={8} empty="No change." columns={[{ label: name, kind: "text" }, { label: "Before", kind: "money" }, { label: "Now", kind: "money" }, { label: "Change", kind: "money", signed: true }]} rows={rows.map((r) => ({ key: r.key, cells: [r.name, r.before, r.now, r.change] }))} />;
  return (
    <>
      <ReportCard title="Where the change is" sub={c ? `${short(c.now.from)} to ${short(c.now.to)} against ${short(c.before.from)} to ${short(c.before.to)}` : undefined}>
        {!c ? <Empty>8 complete weeks of up-to-date invoices are needed.</Empty> : (
          <StepBars label="From the 4 weeks before to the last 4 weeks" money={money} steps={[
            { key: "before", label: "4 weeks before", kind: "total", tone: "sales", amount: c.before.net },
            ...([["quantity", "Quantities", c.parts.quantity], ["price", "Prices", c.parts.price], ["started", "Products not sold before", c.parts.started], ["stopped", "Products no longer sold", c.parts.stopped], ["notSplit", "Invoices without line values", c.parts.notSplit]] as const).filter(([, , v]) => v !== 0).map(([key, label, amount]) => ({ key, label, kind: "change" as const, amount })),
            { key: "now", label: "Last 4 weeks", kind: "result", tone: "gain", amount: c.now.net },
          ]} />
        )}
        {c ? <p className="mt-3 text-[11px] text-[#5E6B63]">This shows where sales changed, not why customers changed.</p> : null}
      </ReportCard>
      {c ? (
        <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
          <ReportCard title="By customer" sub="the biggest changes">{table(c.customers, "Customer")}</ReportCard>
          <ReportCard title="By product" sub="the biggest changes">{table(c.products, "Product")}</ReportCard>
        </div>
      ) : null}
      <ReportCard title="Prices to check" sub="invoiced in the last 14 days, far from the 12 weeks before. A special price looks the same as a mistake">
        <DataTable currency={d.currency} noun="lines" empty="None found. A product needs 8 earlier invoice lines to be checked."
          columns={[{ label: "Invoice", kind: "text" }, { label: "Date", kind: "date" }, { label: "Customer", kind: "text" }, { label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "Price", kind: "money" }, { label: "Usual", kind: "money" }, { label: "Difference", kind: "percent" }, { label: "On this line", kind: "money", signed: true }]}
          rows={d.oddPrices.map((o, i) => ({ key: `${o.saleId}:${i}`, href: `/invoice-reconciliation/${o.saleId}`, cells: [o.invoice, o.date, o.customer, o.product, o.unit || "None", o.price, o.usual, o.percent, o.effect] }))} />
      </ReportCard>
    </>
  );
}

function Actions({ all, tracked, assignees, show, link }: { all: Awaited<ReturnType<typeof getAllIntelligence>>; tracked: TrackedAction[]; assignees: Assignee[]; show: string; link: LinkTo }) {
  const status = new Map(tracked.map((t) => [t.findingKey, t.status]));
  const of = (f: (typeof all.findings)[number]) => status.get(actionKey(f.reportId, f.key)) ?? "OPEN";
  const active = all.findings.filter((f) => !["COMPLETED", "DISMISSED"].includes(of(f)));
  const views = [
    { id: "", label: "To do", rows: active },
    { id: "urgent", label: "Urgent", rows: active.filter((f) => f.priority === "CRITICAL" || f.priority === "HIGH") },
    { id: "new", label: "Nobody has it yet", rows: active.filter((f) => of(f) === "OPEN") },
  ];
  const view = views.find((v) => v.id === show) ?? views[0]!;
  const past = tracked.filter((t) => t.status !== "OPEN");
  const live = new Set(all.findings.map((f) => actionKey(f.reportId, f.key)));
  return (
    <>
      <ReportCard title={view.label} sub="the most urgent first. Open one for the records and to give it to somebody">
        <div className="mb-2 flex flex-wrap gap-1.5" data-print-hide>{views.map((v) => <Link key={v.id} href={link("actions", v.id ? { show: v.id } : {})} aria-current={v === view ? "true" : undefined} className={chip(v === view)}>{v.label} ({v.rows.length})</Link>)}</div>
        {view.rows.length === 0 ? <Empty>Nothing here needs a decision now.</Empty> : <AdviceList findings={view.rows} tracked={tracked} assignees={assignees} />}
      </ReportCard>
      <ReportCard title="Taken on, done or set aside" sub="with the figures of the day it was first taken on">
        <DataTable noun="actions" empty="Nobody has taken on an action yet."
          columns={[{ label: "Action", kind: "text" }, { label: "Status", kind: "text" }, { label: "Who", kind: "text", empty: "Nobody" }, { label: "Note", kind: "text", empty: "None" }, { label: "Now", kind: "text" }]}
          rows={past.map((t) => ({ key: t.id, note: t.evidence.map((e) => `${e.label}: ${e.value}`).join(", "), cells: [t.title, ACTION_STATUS_LABELS[t.status], t.assignedToName, t.statusNote, live.has(t.findingKey) ? "Still in the records" : "No longer in the records"] }))} />
      </ReportCard>
      {all.insufficientEvidence.length > 0 ? <details className="rounded-xl border border-[#E1E7E2] bg-white p-4 text-xs text-[#5E6B63]"><summary className="cursor-pointer font-semibold">Too few records to advise on {plural(all.insufficientEvidence.reduce((s, i) => s + i.notes.length, 0), "point")}</summary><ul className="mt-2 list-disc pl-5">{all.insufficientEvidence.flatMap((i) => i.notes).map((n) => <li key={n}>{n}</li>)}</ul></details> : null}
    </>
  );
}
