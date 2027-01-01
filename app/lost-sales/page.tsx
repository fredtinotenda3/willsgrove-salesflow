import Link from "next/link";
import { redirect } from "next/navigation";
import { SignedBarsChart } from "@/components/charts/contribution";
import { LostShareChart } from "@/components/charts/lost-share";
import { DataTable } from "@/components/money/data-table";
import { StepBars } from "@/components/money/step-bars";
import { getCurrentUser } from "@/lib/auth/current-user";
import { changeOf } from "@/lib/director/overview-core";
import { reportChoices, type ReportFilters } from "@/lib/insights/report";
import { CLAIM_STATUS_LABELS } from "@/lib/invoice-claims/display";
import { bucketDateRange } from "@/lib/lost-sales/analytics-validation";
import { OUTCOMES, lossFindings, type ClaimRow, type Outcome, type Ranked, type Tab } from "@/lib/lost-sales/loss-core";
import { getLossReport, parseLossFilters, type LossReport } from "@/lib/lost-sales/loss-report";
import { suppliedPercent } from "@/lib/lost-sales/shortage-report";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { FindingsList, ReportCard, ReportFigures, ReportPage, chip, reportField } from "../reports/_components/report-page";
import { Heat } from "./_components/heat";

/**
 * Milestone 95 -- what was lost and why, in one report: never supplied (an estimate), claimed by customers (in dispute)
 * and returned at delivery (a loss only when thrown away). The three are never added together. Open to all staff;
 * purchase costs only with the prices permission.
 */
export const instant = false;

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "lost", label: "Lost sales" },
  { id: "claims", label: "Claims" },
  { id: "returns", label: "Returned goods" },
];
type LinkTo = (tab: Tab, extra?: Record<string, string>) => string;
type Money = (v: number) => string;
type Props = { r: LossReport; f: ReportFilters; link: LinkTo; money: Money };
const plural = (count: number, one: string) => `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`;

export default async function LostSalesReportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const sp = await searchParams;
  const get = (key: string) => { const v = sp[key]; return Array.isArray(v) ? v[0] : v; };
  const now = new Date();
  const f = parseLossFilters(get, now);
  const tab: Tab = TABS.find((t) => t.id === get("tab"))?.id ?? "overview";
  const actor = await loadPriceActor(user.id);
  const withCost = actor !== null && hasPricePermission(actor);
  const [r, choices] = await Promise.all([getLossReport(f, now, withCost), reportChoices()]);
  const keep = { ...(f.currency === "USD" ? {} : { currency: f.currency }), ...(f.customerId ? { customer: f.customerId } : {}), ...(f.productId ? { product: f.productId } : {}) };
  const link: LinkTo = (t, extra = {}) => `/lost-sales?${new URLSearchParams({ tab: t, from: f.from, to: f.to, ...keep, ...extra })}`;
  const money: Money = (v) => `${v < 0 ? "-" : ""}${f.currency === "USD" ? "$" : `${f.currency} `}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const props: Props = { r, f, link, money };
  const show = get("show") ?? "";
  return (
    <ReportPage
      title="Lost sales, claims and returns" what="From" path="/lost-sales" tabs={TABS} tab={tab} from={f.from} to={f.to} now={now} keep={keep}
      exportHref={`/api/lost-sales/report/export?${new URLSearchParams({ from: f.from, to: f.to, ...keep })}`}
      filters={
        <>
          <select name="customer" aria-label="Customer" defaultValue={f.customerId ?? ""} className={`${reportField} max-w-44`}><option value="">All customers</option>{choices.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select name="product" aria-label="Product" defaultValue={f.productId ?? ""} className={`${reportField} max-w-44`}><option value="">All products</option>{choices.products.map((p) => <option key={p.id} value={p.id}>{p.itemName}</option>)}</select>
          <select name="currency" aria-label="Currency" defaultValue={f.currency} className={reportField}><option>USD</option><option>ZWG</option></select>
        </>
      }
    >
      {r.failed.length > 0 ? <p role="alert" className="rounded-lg bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">Could not be loaded: {r.failed.join(", ")}. Reload the page to try again.</p> : null}
      {tab === "overview" ? <Overview {...props} /> : null}
      {tab === "lost" && r.shortage ? <Lost {...props} /> : null}
      {tab === "claims" && r.claims ? <Claims {...props} show={show} /> : null}
      {tab === "returns" && r.returns ? <Returns {...props} show={show} withCost={withCost && f.currency === "USD"} /> : null}
      <p className="text-[11px] text-[#5E6B63]">Lost sales are an estimate at order prices, by order date. A claim is in dispute until it is settled; only a SAP credit note is money given back. Returned goods are a loss only when thrown away. Rejected goods can also be in a claim, so these figures are never added together.</p>
    </ReportPage>
  );
}

const Note = ({ children }: { children: React.ReactNode }) => <p className="rounded-lg border border-[#EAD9A8] bg-[#FFFBEF] px-4 py-2 text-xs text-[#5B4A12]">{children}</p>;
function Waiting({ r }: { r: LossReport }) {
  const s = r.shortage;
  return !s || s.waiting === 0 ? null : <Note>{plural(s.waiting, "order")} of these dates {s.waiting === 1 ? "is" : "are"} not compared with an invoice yet. What was short on {s.waiting === 1 ? "it" : "them"} is not known and not counted. <Link href="/invoicing" className="font-semibold underline" data-print-hide>Compare orders</Link></Note>;
}

function Overview({ r, f, link, money }: Props) {
  const { shortage: s, claims: c, returns: b, credits } = r;
  const before = s && s.before.orders > 0 ? s.before.lostPercent : null;
  const list = lossFindings(s, c, b, credits, link);
  const none = "Not loaded";
  return (
    <>
      <Waiting r={r} />
      <ReportFigures items={[
        { label: "Lost sales, estimate", value: s ? money(s.totals.lost) : none, detail: s ? `${s.totals.ordersShort} of ${plural(s.totals.orders, "compared order")} short` : "", href: link("lost") },
        { label: "Supplied", value: s ? (s.totals.lostPercent === null ? "Not known" : `${suppliedPercent(s.totals.lostPercent)}%`) : none, change: s && s.totals.lostPercent !== null && before !== null ? changeOf(suppliedPercent(s.totals.lostPercent), suppliedPercent(before), { up: "good", points: true }) : null, detail: before === null ? "No compared orders before this" : "Against the same number of days before", href: link("lost") },
        { label: "Claims raised", value: c ? money(c.raised.claimed) : none, detail: c ? `${plural(c.raised.claims, "claim")}. ${c.now.claims} open now` : "", href: link("claims") },
        { label: "Credited by SAP", value: credits ? money(credits.amount) : f.productId ? "Not by product" : none, detail: credits ? `${plural(credits.notes, "credit note")} of these dates` : "A credit note has only a total", href: "/returns-credits" },
        { label: "Came back at delivery", value: b ? money(b.back) : none, detail: b ? `${b.percent === null ? "" : `${b.percent}% of deliveries. `}${b.loss !== null ? `${money(b.loss)} thrown away` : `${plural(b.thrownLines, "line")} thrown away`}` : "", href: link("returns") },
      ]} />
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="What to decide" sub="the most money first">
          {list.length === 0 ? <p className="py-8 text-center text-sm font-semibold text-[#1F7A4D]">Nothing needs a decision here.</p> : <FindingsList list={list.slice(0, 5)} money={money} note={`Estimates, disputes and real losses. Do not add them up.${list.length > 5 ? ` ${list.length - 5} smaller not shown.` : ""}`} />}
        </ReportCard>
        {s ? (
          <ReportCard title="Is supply getting better?" sub="share of orders not supplied, by order date">
            <LostShareChart points={s.points} currency={f.currency} hrefs={s.points.map((p) => { const d = bucketDateRange(p.bucket, p.bucket.length === 7 ? "month" : s.points.length > 1 && Date.parse(s.points[1]!.bucket) - Date.parse(s.points[0]!.bucket) > 86_400_000 ? "week" : "day"); return link("lost", { from: d.dateFrom < f.from ? f.from : d.dateFrom, to: d.dateTo > f.to ? f.to : d.dateTo }); })} />
          </ReportCard>
        ) : null}
      </div>
    </>
  );
}

function Lost({ r, f, link, money }: Props) {
  const s = r.shortage!;
  const t = s.totals;
  if (t.ordersShort === 0) return <><Waiting r={r} /><ReportCard title="Lost sales"><p className="py-8 text-center text-sm text-[#5E6B63]">{t.orders === 0 ? "No order of these dates is compared with its invoice yet." : `Nothing was short on ${plural(t.orders, "compared order")}.`}</p></ReportCard></>;
  const productHref = (id: string | null) => (id ? link("lost", { product: id }) : undefined);
  return (
    <>
      <Waiting r={r} />
      {s.truncated ? <p role="alert" className="text-xs font-semibold text-red-800">Too many order lines: the oldest are left out. Choose fewer days.</p> : null}
      {t.unpriced > 0 ? <Note>{plural(t.unpriced, "short line")} without a price {t.unpriced === 1 ? "is" : "are"} not in the figures, so the loss is higher.</Note> : null}
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="Products that cost the most" sub={`${money(t.lost)} in all`} more={{ href: `/lost-sales/records?from=${f.from}&to=${f.to}&short=1`, label: "What to buy" }}>
          <SignedBarsChart pick="largest" tone="loss" what="Lost sales" noun="products" currency={f.currency} empty="No priced product was short." rows={s.products.filter((p) => p.lost > 0).map((p) => ({ key: p.key, label: p.product, value: p.lost, href: productHref(p.productId), tip: [{ name: "Ordered", value: `${p.ordered.toLocaleString("en-US")} ${p.unit}` }, { name: "Not supplied", value: `${p.short.toLocaleString("en-US")} ${p.unit}` }, { name: "Lost", value: money(p.lost) }], note: `Short on ${p.ordersShort} of ${plural(p.orders, "order")}` }))} />
        </ReportCard>
        <ReportCard title="Customers short the most">
          <SignedBarsChart pick="largest" tone="loss" what="Lost sales" noun="customers" currency={f.currency} empty="No customer was short." rows={s.customers.filter((c) => c.lost > 0).map((c) => ({ key: c.customerId, label: c.customer, value: c.lost, href: link("lost", { customer: c.customerId }), tip: [{ name: "Asked for", value: money(c.asked) }, { name: "Not supplied", value: money(c.lost) }], note: c.lostPercent === null ? undefined : `${c.lostPercent}% of what it asked for` }))} />
        </ReportCard>
      </div>
      {s.heat ? <ReportCard title="Is it repeating?" sub="a row that stays dark is short again and again. White: supplied. Dot: not ordered"><Heat heat={s.heat} money={money} /></ReportCard> : null}
      <ReportCard title="Every product that was short" sub="the most money first. Click a heading to sort, a name to see only that product">
        <DataTable currency={f.currency} noun="products" empty="Nothing was short." sort={{ column: 6, down: true }}
          columns={[{ label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "Ordered", kind: "count" }, { label: "Not supplied", kind: "count" }, { label: "Orders", kind: "count" }, { label: "Orders short", kind: "count" }, { label: "Lost", kind: "money", empty: "No price" }, { label: "Share of the loss", kind: "percent" }]}
          rows={s.products.map((p) => ({ key: p.key, href: productHref(p.productId), cells: [p.product, p.unit, p.ordered, p.short, p.orders, p.ordersShort, p.lost === 0 ? null : p.lost, p.share] }))} total={["Total", null, null, null, t.orders, t.ordersShort, t.lost, null]} />
      </ReportCard>
      <ReportCard title="Every short line" sub="a name opens the order">
        <DataTable currency={f.currency} noun="lines" empty="Nothing was short." sort={{ column: 7, down: true }}
          columns={[{ label: "Order", kind: "text" }, { label: "Date", kind: "date" }, { label: "Customer", kind: "text" }, { label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "Ordered", kind: "count" }, { label: "Not supplied", kind: "count" }, { label: "Lost", kind: "money", empty: "No price" }]}
          rows={s.lines.slice(0, 2000).map((l, i) => ({ key: `${l.orderId}|${i}`, href: `/orders/${l.orderId}`, cells: [l.reference, l.day, l.customer, l.product, l.unit, l.ordered, l.short, l.lost] }))} total={s.lines.length <= 2000 ? ["Total", null, null, null, null, null, null, t.lost] : undefined} />
        {s.lines.length > 2000 ? <p className="mt-2 text-[11px] text-[#5E6B63]">The 2,000 costliest lines. Excel has all {s.lines.length.toLocaleString("en-US")}.</p> : null}
      </ReportCard>
    </>
  );
}

const reasonBars = (rows: Ranked[], money: Money, noun: string) => rows.map((x) => ({ key: x.key, label: x.label, value: x.value, tip: [{ name: "Value", value: money(x.value) }], note: plural(x.count, noun) }));

function Claims({ r, f, link, money, show }: Props & { show: string }) {
  const c = r.claims!;
  const a = c.raised;
  const raised = new Set(c.raisedIds);
  const views: { id: string; label: string; rows: ClaimRow[] }[] = [
    { id: "", label: "Raised in these dates", rows: c.rows.filter((x) => raised.has(x.id)) },
    { id: "open", label: "Open now", rows: c.rows.filter((x) => x.open) },
    { id: "owed", label: "Approved, not credited", rows: c.rows.filter((x) => x.owed > 0) },
  ];
  const view = views.find((v) => v.id === show) ?? views[0]!;
  const change = (key: string, label: string, amount: number, tone?: "cost" | "loss") => (amount === 0 ? [] : [{ key, label, kind: "change" as const, tone, amount: -amount }]);
  return (
    <>
      {c.otherCurrency > 0 ? <p className="text-xs text-[#5E6B63]">{plural(c.otherCurrency, "claim")} of these dates in another currency, or on an invoice without one, not counted.</p> : null}
      {c.truncated ? <p role="alert" className="text-xs font-semibold text-red-800">Too many claims: only the newest are counted. Choose fewer days.</p> : null}
      {f.productId ? <p className="text-xs text-[#5E6B63]">Whole claims that include this product, with their other products.</p> : null}
      <div className="grid gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="What became of the claims" sub={`${plural(a.claims, "claim")} raised in these dates${a.days === null ? "" : `, settled in ${a.days} day${a.days === 1 ? "" : "s"} on average`}`}>
          {a.claims === 0 ? <p className="py-8 text-center text-sm text-[#5E6B63]">No claim was raised in these dates.</p> : (
            <StepBars label="From claimed to credited" money={money} steps={[
              { key: "claimed", label: "Claimed", kind: "total", tone: "sales", amount: a.claimed },
              ...change("rejected", "Rejected", a.rejected, "cost"), ...change("settled", "Settled without a credit note", a.settledWithout, "cost"), ...change("open", "Still open", a.open, "loss"),
              { key: "credited", label: "Credited by SAP", kind: "result", tone: "gain", amount: a.credited },
            ]} />
          )}
          {a.unpriced > 0 ? <p className="mt-3 text-xs text-[#5B4A12]">{plural(a.unpriced, "claimed line")} without a price, not in the figures.</p> : null}
        </ReportCard>
        <ReportCard title="Why customers claim" sub="claimed value of these dates"><SignedBarsChart pick="largest" tone="loss" what="Claimed" noun="reasons" currency={f.currency} empty="No claim was raised in these dates." rows={reasonBars(c.reasons, money, "claim")} /></ReportCard>
      </div>
      <ReportCard title="Open now, by age" sub={c.now.claims === 0 ? "no claim is open" : `${plural(c.now.claims, "claim")}, ${money(c.now.claimed)}, the oldest ${plural(c.now.oldest!, "day")}`}>
        <dl className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border border-[#E8EBE6] bg-[#E8ECE8]">
          {c.now.ages.map((g, i) => <div key={g.key} className="bg-white px-4 py-3"><dt className="text-[11px] font-semibold text-[#5E6B63]">{g.name}</dt><dd className={`mt-0.5 text-lg font-bold tabular-nums ${i === 2 && g.claims > 0 ? "text-red-800" : "text-[#17251E]"}`}>{g.claims}</dd><dd className="text-[11px] tabular-nums text-[#5E6B63]">{money(g.claimed)}</dd></div>)}
        </dl>
      </ReportCard>
      <ReportCard title={view.label} sub="open claims first. A name opens the claim" more={{ href: "/invoice-claims", label: "Work on claims" }}>
        <div className="mb-3 flex flex-wrap gap-1.5" data-print-hide>{views.map((v) => <Link key={v.id} href={link("claims", v.id ? { show: v.id } : {})} aria-current={v === view ? "true" : undefined} className={chip(v === view)}>{v.label} ({v.rows.length})</Link>)}</div>
        <DataTable currency={f.currency} noun="claims" empty="No claim here."
          columns={[{ label: "Claim", kind: "text" }, { label: "Customer", kind: "text" }, { label: "Raised", kind: "date" }, { label: "Against", kind: "text" }, { label: "Reason", kind: "text" }, { label: "Status", kind: "text" }, { label: "Days", kind: "count" }, { label: "Claimed", kind: "money", empty: "No price" }, { label: "Approved", kind: "money" }, { label: "Credited", kind: "money" }]}
          rows={view.rows.map((x) => ({ key: x.id, href: `/invoice-claims/${x.id}`, note: x.products.length === 1 ? x.products[0] : plural(x.products.length, "product"), cells: [x.reference, x.customer, x.day, x.document, x.reasons.join(", "), CLAIM_STATUS_LABELS[x.status] ?? x.status, x.open ? x.age : x.days, x.claimed === 0 && x.unpriced > 0 ? null : x.claimed, x.approved, x.credited] }))} />
      </ReportCard>
      {c.products.length > 0 ? (
        <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
          <ReportCard title="Products claimed"><RankTable rows={c.products} name="Product" what="Claimed" counted="Claims" currency={f.currency} /></ReportCard>
          <ReportCard title="Customers who claim"><RankTable rows={c.customers} name="Customer" what="Claimed" counted="Claims" currency={f.currency} href={(x) => link("claims", { customer: x.key })} /></ReportCard>
        </div>
      ) : null}
    </>
  );
}

function RankTable({ rows, name, what, counted, currency, href }: { rows: (Ranked & { percent?: number | null })[]; name: string; what: string; counted: string; currency: string; href?: (x: Ranked) => string }) {
  const share = rows.some((x) => x.percent !== undefined);
  return <DataTable currency={currency} noun={`${name.toLowerCase()}s`} pageSize={8} empty="Nothing here." sort={{ column: 2, down: true }} columns={[{ label: name, kind: "text" }, { label: counted, kind: "count" }, { label: what, kind: "money" }, ...(share ? [{ label: "Of its deliveries", kind: "percent" as const }] : [])]} rows={rows.map((x) => ({ key: x.key, href: href?.(x), cells: [x.label, x.count, x.value, ...(share ? [x.percent ?? null] : [])] }))} />;
}

function Returns({ r, f, link, money, show, withCost }: Props & { show: string; withCost: boolean }) {
  const b = r.returns!;
  if (b.lines === 0) return <ReportCard title="Returned goods"><p className="py-8 text-center text-sm text-[#5E6B63]">{b.percent === null ? "No delivery was recorded in these dates." : "Nothing was rejected at delivery in these dates."}</p></ReportCard>;
  const view = (["stock", "thrown", "unknown"] as Outcome[]).find((o) => o === show);
  const rows = view ? b.rows.filter((x) => x.outcome === view) : b.rows;
  const step = (key: string, label: string, amount: number, tone: "cost" | "sales") => (amount === 0 ? [] : [{ key, label, kind: "change" as const, tone, amount: -amount }]);
  return (
    <>
      {b.truncated ? <p role="alert" className="text-xs font-semibold text-red-800">Too many delivery lines: only the newest are counted. Choose fewer days.</p> : null}
      {b.unknownLines > 0 ? <Note>For {plural(b.unknownLines, "returned line")} nobody recorded what happened to the goods, so the loss is not known. <Link href={link("returns", { show: "unknown" })} className="font-semibold underline" data-print-hide>See them</Link></Note> : null}
      <div className="grid gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="What happened to the goods" sub={`at order price${b.percent === null ? "" : `. ${b.percent}% of deliveries came back`}`}>
          <StepBars label="From returned to thrown away" money={money} steps={[
            { key: "back", label: "Came back", kind: "total", tone: "sales", amount: b.back },
            ...step("stock", OUTCOMES.stock, b.stock, "sales"), ...step("unknown", OUTCOMES.unknown, b.unknown, "cost"),
            { key: "thrown", label: OUTCOMES.thrown, kind: "result", tone: "loss", amount: b.thrown },
          ]} />
          <p className="mt-3 text-xs text-[#17251E]">{b.loss !== null ? <>The loss is what the thrown goods cost to buy: <b>{money(b.loss)}</b>.{b.lossUnknown > 0 ? ` ${plural(b.lossUnknown, "line")} without a purchase cost not in it.` : ""}</> : `${plural(b.thrownLines, "line")} thrown away.`}{b.unpriced > 0 ? ` ${plural(b.unpriced, "returned line")} without an order price not in the bars.` : ""}{b.olderDamaged > 0 ? ` ${plural(b.olderDamaged, "return")} taken on a claim as damaged or expired ${b.olderDamaged === 1 ? "is" : "are"} not valued here.` : ""}</p>
        </ReportCard>
        <ReportCard title="Why goods came back" sub="at order price"><SignedBarsChart pick="largest" tone="loss" what="Returned" noun="reasons" currency={f.currency} empty="No reason recorded." rows={reasonBars(b.reasons, money, "line")} /></ReportCard>
      </div>
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="Products returned"><RankTable rows={b.products} name="Product" what="Came back" counted="Lines" currency={f.currency} /></ReportCard>
        <ReportCard title="Customers who return"><RankTable rows={b.customers} name="Customer" what="Came back" counted="Lines" currency={f.currency} href={(x) => link("returns", { customer: x.key })} /></ReportCard>
      </div>
      <ReportCard title={view ? OUTCOMES[view] : "Every returned line"} sub="a name opens the order">
        <div className="mb-3 flex flex-wrap gap-1.5" data-print-hide>
          <Link href={link("returns")} aria-current={view ? undefined : "true"} className={chip(!view)}>All ({b.rows.length})</Link>
          {(["unknown", "thrown", "stock"] as Outcome[]).map((o) => <Link key={o} href={link("returns", { show: o })} aria-current={o === view ? "true" : undefined} className={chip(o === view)}>{OUTCOMES[o]} ({b.rows.filter((x) => x.outcome === o).length})</Link>)}
        </div>
        <DataTable currency={f.currency} noun="lines" empty="No line here." sort={{ column: 1, down: true }}
          columns={[{ label: "Order", kind: "text" }, { label: "Delivered", kind: "date" }, { label: "Customer", kind: "text" }, { label: "Product", kind: "text" }, { label: "Came back", kind: "count" }, { label: "Unit", kind: "text" }, { label: "Order value", kind: "money", empty: "No price" }, { label: "Reason", kind: "text" }, { label: "What happened", kind: "text" }, ...(withCost ? [{ label: "Loss", kind: "money" as const, empty: "Not known" }] : []), { label: "Claim", kind: "text", empty: "None" }]}
          rows={rows.map((x) => ({ key: x.id, href: `/orders/${x.orderId}`, cells: [x.reference, x.day, x.customer, x.product, x.quantity, x.unit, x.value, x.reason, x.outcome === "thrown" && x.thrownQuantity < x.quantity ? `${x.thrownQuantity} thrown away, the rest resold or in stock` : OUTCOMES[x.outcome], ...(withCost ? [x.outcome === "stock" ? 0 : x.loss] : []), x.claim?.reference ?? null] }))} />
      </ReportCard>
    </>
  );
}
