import Link from "next/link";
import { redirect } from "next/navigation";
import { SalesOverTimeChart } from "@/components/charts/sales-over-time";
import { SignedBarsChart } from "@/components/charts/contribution";
import { DataTable, type Column } from "@/components/money/data-table";
import { StepBars } from "@/components/money/step-bars";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getOrderReport, parseReportFilters, reportChoices, type OrderReportData } from "@/lib/insights/report";
import { NOBODY, REASONS, REASON_NAMES, reportFindings, type Group, type LineResult, type Reason, type Tab } from "@/lib/insights/report-core";
import { getInvoicedRevenueReport, type InvoicedRevenueReport } from "@/lib/invoiced-revenue/report";
import { bucketDateRange } from "@/lib/lost-sales/analytics-validation";
import { FindingsList, ReportCard, ReportFigures, ReportPage, chip, reportField } from "../reports/_components/report-page";

/**
 * Milestone 94 -- order against invoice: what customers ordered, what SAP invoiced for it, and one reason for every
 * dollar in between. By the order date, so the figures are those of the Director's page. Open to all staff: selling
 * figures only, never a cost.
 */
export const instant = false;

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "products", label: "Products" },
  { id: "customers", label: "Customers" },
  { id: "salespeople", label: "Salespeople" },
  { id: "orders", label: "Orders" },
  { id: "lines", label: "Lines that differ" },
  { id: "invoices", label: "SAP invoices" },
];
/** Who sells what, and all of SAP's invoices: for managers, as on the pages these tabs replaced. */
const MANAGERS_ONLY = new Set<Tab>(["salespeople", "invoices"]);
type Params = { tab?: string; from?: string; to?: string; currency?: string; customer?: string; product?: string; reason?: string; show?: string; person?: string };
type LinkTo = (tab: Tab, extra?: Record<string, string>) => string;
type Money = (v: number) => string;
const plural = (count: number, one: string) => `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`;

export default async function OrderAgainstInvoicePage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const sp = await searchParams;
  const now = new Date();
  const f = parseReportFilters((k) => sp[k as keyof Params], now);
  const manager = user.role === "SALES_MANAGER" || user.role === "ADMINISTRATOR";
  const tabs = TABS.filter((t) => manager || !MANAGERS_ONLY.has(t.id));
  const tab: Tab = tabs.find((t) => t.id === sp.tab)?.id ?? "overview";
  const [r, choices, revenue] = await Promise.all([getOrderReport(f), reportChoices(), tab === "invoices" ? getInvoicedRevenueReport({ from: f.from, to: f.to, canSeeCosts: false }) : null]);
  const keep = { ...(f.currency === "USD" ? {} : { currency: f.currency }), ...(f.customerId ? { customer: f.customerId } : {}), ...(f.productId ? { product: f.productId } : {}) };
  const link: LinkTo = (t, extra = {}) => `/insights?${new URLSearchParams({ tab: t, from: f.from, to: f.to, ...keep, ...extra })}`;
  const money: Money = (v) => `${v < 0 ? "-" : ""}${f.currency === "USD" ? "$" : `${f.currency} `}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  // Lost sales has the same dates and filters, by the same order date.
  const lostHref = `/lost-sales?${new URLSearchParams({ tab: "lost", from: f.from, to: f.to, ...keep })}`;
  return (
    <ReportPage
      title="Order against invoice" what={tab === "invoices" ? "Invoices dated" : "Orders of"} path="/insights" tabs={tabs.map((t) => (t.id === "lines" && r.lines.length > 0 ? { ...t, label: `${t.label} (${differing(r).length})` } : t))} tab={tab} from={f.from} to={f.to} now={now} keep={keep}
      exportHref={`/api/insights/export?${new URLSearchParams({ from: f.from, to: f.to, ...keep })}`}
      filters={
        <>
          <select name="customer" aria-label="Customer" defaultValue={f.customerId ?? ""} className={`${reportField} max-w-44`}><option value="">All customers</option>{choices.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select name="product" aria-label="Product" defaultValue={f.productId ?? ""} className={`${reportField} max-w-44`}><option value="">All products</option>{choices.products.map((p) => <option key={p.id} value={p.id}>{p.itemName}</option>)}</select>
          <select name="currency" aria-label="Currency" defaultValue={f.currency} className={reportField}><option>USD</option><option>ZWG</option></select>
        </>
      }
    >
      {r.truncated ? <p role="alert" className="text-xs font-semibold text-red-800">Too many orders: only the newest 3,000 are counted. Choose a shorter period.</p> : null}
      {tab === "invoices" ? <Invoices v={revenue!} currency={f.currency} money={money} filtered={Boolean(f.customerId || f.productId)} /> : r.totals.orders === 0 ? <ReportCard title="No orders"><p className="py-8 text-center text-sm text-[#5E6B63]">No {f.currency} order for this choice. Choose other dates or clear the filters.</p></ReportCard> : (
        <>
          {tab === "overview" ? <Overview r={r} link={link} money={money} lostHref={lostHref} /> : null}
          {tab === "products" ? <Products r={r} link={link} money={money} currency={f.currency} /> : null}
          {tab === "customers" ? <Customers r={r} link={link} money={money} currency={f.currency} /> : null}
          {tab === "salespeople" ? <Salespeople r={r} link={link} currency={f.currency} /> : null}
          {tab === "orders" ? <Orders r={r} sp={sp} manager={manager} link={link} currency={f.currency} /> : null}
          {tab === "lines" ? <Lines r={r} sp={sp} link={link} money={money} currency={f.currency} /> : null}
          <p className="text-[11px] text-[#5E6B63]">Before VAT, at order prices, by the date on the order. An order is not revenue. Not supplied is an estimate.{r.sales.unpriced > 0 ? ` ${plural(r.sales.unpriced, "line")} without a price on the order ${r.sales.unpriced === 1 ? "is" : "are"} not in Ordered.` : ""}</p>
        </>
      )}
    </ReportPage>
  );
}

/** Lines of compared orders with a difference; those that only wait for their invoice are not a difference yet. */
const differing = (r: OrderReportData) => r.lines.filter((l) => !l.reasons.includes("waiting"));

function Overview({ r, link, money, lostHref }: { r: OrderReportData; link: LinkTo; money: Money; lostHref: string }) {
  const t = r.totals;
  const priced = t.parts.price ?? 0;
  const list = reportFindings(r, link, lostHref);
  const range = new URLSearchParams(link("orders").split("?")[1]);
  const bars = r.sales.points.map((p) => {
    const d = bucketDateRange(p.bucket, r.period);
    const q = new URLSearchParams(range);
    q.set("from", d.dateFrom < range.get("from")! ? range.get("from")! : d.dateFrom);
    q.set("to", d.dateTo > range.get("to")! ? range.get("to")! : d.dateTo);
    return `/insights?${q}`;
  });
  return (
    <>
      <ReportFigures items={[
        { label: "Ordered", value: money(t.ordered), detail: plural(t.orders, "order"), href: link("orders") },
        { label: "Waiting for an invoice", value: money(-t.waiting), detail: plural(t.waitingOrders, "order"), href: link("orders", { show: "waiting" }) },
        { label: "Invoiced for these orders", value: money(t.invoiced), detail: `${plural(t.compared, "order")} compared`, href: link("orders", { show: "compared" }) },
        { label: "Supplied", value: t.supplied === null ? "Not known" : `${t.supplied}%`, detail: t.supplied === null ? "No order compared yet" : `${money(t.lost)} not supplied`, href: lostHref },
        { label: "At another price", value: money(priced), detail: "Invoice against order price", href: link("lines", { reason: "price" }) },
      ]} />
      <div className="grid gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="From order to invoice" sub="every dollar has one reason">
          <StepBars label="From what was ordered to what was invoiced" money={money} steps={[
            { key: "ordered", label: "Ordered", kind: "total", tone: "sales", amount: t.ordered },
            ...REASONS.flatMap((k) => (t.parts[k] ? [{ key: k, label: REASON_NAMES[k], kind: "change" as const, tone: k === "waiting" ? ("cost" as const) : undefined, amount: t.parts[k]! }] : [])),
            { key: "invoiced", label: "Invoiced", kind: "result", tone: "gain", amount: t.invoiced },
          ]} />
          {r.unlinked.length > 0 ? <p className="mt-3 text-xs text-[#5B4A12]">SAP also invoiced {money(r.unlinkedValue)} on these orders for products that are not on them. It is not in these figures. <Link href={link("lines", { reason: "unlinked" })} className="font-semibold underline" data-print-hide>See the lines</Link></p> : null}
        </ReportCard>
        <ReportCard title="What to correct" sub="the most money first">
          {list.length === 0 ? <p className="py-8 text-center text-sm font-semibold text-[#1F7A4D]">{t.compared > 0 ? "Every compared order matches its invoice." : "No order is compared yet."}</p> : <FindingsList list={list} money={money} note="These are different matters, so do not add them up." />}
        </ReportCard>
      </div>
      <ReportCard title="What became of the orders" sub="by order date. Click a bar to see its orders"><SalesOverTimeChart sales={r.sales} hrefs={bars} /></ReportCard>
    </>
  );
}

const MONEY: Column[] = [{ label: "Ordered", kind: "money" }, { label: "Waiting", kind: "money" }, { label: "Invoiced", kind: "money" }, { label: "Difference", kind: "money", signed: true }, { label: "Supplied", kind: "percent", empty: "Not compared" }];
const cells = (x: Group) => [x.ordered, -x.waiting || 0, x.invoiced, x.difference, x.supplied];
const totalCells = (r: OrderReportData) => cells(r.totals);
/** Bars only for what differs on compared orders: an order that waits is not a difference yet. */
const bars = (rows: Group[], href: (x: Group) => string, money: Money) => rows.filter((x) => x.difference !== 0).map((x) => ({
  key: x.key, label: x.label, value: x.difference, href: href(x),
  tip: [{ name: "Ordered", value: money(x.ordered) }, ...REASONS.flatMap((k) => (x.parts[k] ? [{ name: REASON_NAMES[k], value: money(x.parts[k]!) }] : [])), { name: "Invoiced", value: money(x.invoiced) }],
}));

function Products({ r, link, money, currency }: { r: OrderReportData; link: LinkTo; money: Money; currency: string }) {
  const href = (x: Group) => link("lines", { show: x.key });
  return (
    <>
      <ReportCard title="Which products differ most" sub="invoiced less ordered, on compared orders"><SignedBarsChart pick="largest" what="Difference" noun="products" currency={currency} empty="No difference on the compared orders." rows={bars(r.products, href, money)} /></ReportCard>
      <ReportCard title="Every product" sub="the largest shortfall first. Click a heading to sort, a name to see its lines">
        <DataTable currency={currency} noun="products" empty="No product." sort={{ column: 7, down: false }}
          columns={[{ label: "Product", kind: "text" }, { label: "Unit", kind: "text" }, { label: "Quantity ordered", kind: "count" }, { label: "Quantity invoiced", kind: "count", empty: "Other unit" }, ...MONEY]}
          rows={r.products.map((x) => ({ key: x.key, href: href(x), cells: [x.label, x.unit, x.orderedQuantity, x.invoicedQuantity, ...cells(x)] }))} total={["Total", null, null, null, ...totalCells(r)]} />
      </ReportCard>
    </>
  );
}

function Customers({ r, link, money, currency }: { r: OrderReportData; link: LinkTo; money: Money; currency: string }) {
  const href = (x: Group) => link("orders", { customer: x.key });
  return (
    <>
      <ReportCard title="Which customers differ most" sub="invoiced less ordered, on compared orders"><SignedBarsChart pick="largest" what="Difference" noun="customers" currency={currency} empty="No difference on the compared orders." rows={bars(r.customers, href, money)} /></ReportCard>
      <ReportCard title="Every customer" sub="the largest shortfall first. Click a heading to sort, a name to see its orders">
        <DataTable currency={currency} noun="customers" empty="No customer." sort={{ column: 5, down: false }}
          columns={[{ label: "Customer", kind: "text" }, { label: "Orders", kind: "count" }, ...MONEY]}
          rows={r.customers.map((x) => ({ key: x.key, href: href(x), cells: [x.label, x.orders, ...cells(x)] }))} total={["Total", r.totals.orders, ...totalCells(r)]} />
      </ReportCard>
    </>
  );
}

function Salespeople({ r, link, currency }: { r: OrderReportData; link: LinkTo; currency: string }) {
  const nobody = r.salespeople.find((x) => x.key === NOBODY);
  return (
    <ReportCard title="Every salesperson" sub="by the salesperson named on the order. A name shows the orders">
      <DataTable currency={currency} noun="salespeople" empty="No order." sort={{ column: 2, down: true }}
        columns={[{ label: "Salesperson", kind: "text" }, { label: "Orders", kind: "count" }, ...MONEY]}
        rows={r.salespeople.map((x) => ({ key: x.key, href: link("orders", { person: x.key }), cells: [x.label, x.orders, ...cells(x)] }))} total={["Total", r.totals.orders, ...totalCells(r)]} />
      {nobody ? <p className="mt-2 text-[11px] text-[#5E6B63]">{plural(nobody.orders, "order")} {nobody.orders === 1 ? "names" : "name"} no salesperson, for example orders from the customer portal. They are not credited to anybody.</p> : null}
    </ReportCard>
  );
}

/** What SAP invoiced in all, by invoice date: also invoices with no order here. It is the Invoiced figure of the Director's page. */
function Invoices({ v, currency, money, filtered }: { v: InvoicedRevenueReport; currency: string; money: Money; filtered: boolean }) {
  const c = v.revenue.find((x) => x.currency === currency);
  const customers = v.customers.filter((x) => x.currency === currency);
  const products = v.products.filter((x) => x.currency === currency);
  if (!c) return <ReportCard title="SAP invoices"><p className="py-8 text-center text-sm text-[#5E6B63]">No {currency} invoice is dated in this period.</p></ReportCard>;
  const fact = (label: string, value: string, detail: string) => <div key={label} className="bg-white px-4 py-3"><dt className="text-[11px] font-semibold text-[#5E6B63]">{label}</dt><dd className="mt-0.5 text-lg font-bold tabular-nums text-[#17251E]">{value}</dd><dd className="text-[11px] text-[#5E6B63]">{detail}</dd></div>;
  return (
    <>
      {v.truncated ? <p role="alert" className="text-xs font-semibold text-red-800">Too many invoices to count them all. Choose fewer days.</p> : null}
      {filtered ? <p className="text-xs text-[#5E6B63]">All customers and products: the choice above does not apply to this tab.</p> : null}
      <ReportCard title="What SAP invoiced" sub="by the date on the invoice, with or without an order here">
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[#E8EBE6] bg-[#E8ECE8] lg:grid-cols-4">
          {fact("Invoiced, before VAT", money(Number(c.actual.net)), plural(c.actual.invoices, "invoice"))}
          {fact("VAT", money(Number(c.actual.vat)), `${money(Number(c.actual.gross))} with VAT`)}
          {fact("Credit notes", money(Number(c.creditNotes.amount)), `${c.creditNotes.count} in SAP. Shown, not taken off`)}
          {fact("Not counted", String(c.unconfirmed.invoices + c.cancelled + c.recorded.invoices), c.unconfirmed.invoices + c.cancelled + c.recorded.invoices > 0 ? "invoices, see below" : "every invoice is counted")}
        </dl>
        {c.unconfirmed.invoices + c.cancelled + c.recorded.invoices > 0 ? <p className="mt-2 text-[11px] text-[#5E6B63]">Not counted: {[c.unconfirmed.invoices ? `${c.unconfirmed.invoices} that do not show whether they include VAT (${money(Number(c.unconfirmed.value))})` : "", c.recorded.invoices ? `${c.recorded.invoices} typed in here and not from SAP (${money(Number(c.recorded.value))})` : "", c.cancelled ? `${c.cancelled} cancelled in SAP` : ""].filter(Boolean).join("; ")}.</p> : null}
      </ReportCard>
      <div className="grid items-start gap-4 *:min-w-0 xl:grid-cols-2 print:grid-cols-2">
        <ReportCard title="By customer"><DataTable currency={currency} noun="customers" empty="No customer." sort={{ column: 2, down: true }} columns={[{ label: "Customer", kind: "text" }, { label: "Invoices", kind: "count" }, { label: "Invoiced", kind: "money" }]} rows={customers.map((x) => ({ key: x.customerId ?? x.customer, href: x.customerId ? `/customers/${x.customerId}` : null, cells: [x.customer, x.invoices, Number(x.net)] }))} total={["Total", c.actual.invoices, Number(c.actual.net)]} /></ReportCard>
        <ReportCard title="By product"><DataTable currency={currency} noun="products" empty="No invoice shows the value of its lines." sort={{ column: 3, down: true }} columns={[{ label: "Product", kind: "text" }, { label: "Quantity", kind: "count", empty: "Mixed units" }, { label: "Unit", kind: "text", empty: "" }, { label: "Invoiced", kind: "money" }]} rows={products.map((x, i) => ({ key: `${x.code ?? x.description}|${i}`, cells: [x.description, x.quantity === null ? null : Number(x.quantity), x.unit, Number(x.net)] }))} /></ReportCard>
      </div>
    </>
  );
}

function Orders({ r, sp, link, currency, manager }: { r: OrderReportData; manager: boolean; sp: Params; link: LinkTo; currency: string }) {
  const person = manager ? r.salespeople.find((x) => x.key === sp.person) : undefined;
  const own = person ? r.orders.filter((o) => o.salespersonKey === person.key) : r.orders;
  const keep: Record<string, string> = person ? { person: person.key } : {};
  const views = [
    { id: "", label: "Every order", rows: own },
    { id: "waiting", label: "Waiting for an invoice", rows: own.filter((o) => !o.compared) },
    { id: "compared", label: "Compared", rows: own.filter((o) => o.compared) },
    { id: "differs", label: "Compared, with a difference", rows: own.filter((o) => o.compared && o.differing > 0) },
  ];
  const view = views.find((v) => v.id === (sp.show ?? "")) ?? views[0]!;
  return (
    <ReportCard title={person ? `${view.label}: ${person.label}` : view.label} sub="the largest shortfall first. A name opens the order" more={person ? { href: link("orders"), label: "Every salesperson" } : undefined}>
      <div className="mb-3 flex flex-wrap gap-1.5" data-print-hide>{views.map((v) => <Link key={v.id} href={link("orders", { ...keep, ...(v.id ? { show: v.id } : {}) })} aria-current={v === view ? "true" : undefined} className={chip(v === view)}>{v.label} ({v.rows.length})</Link>)}</div>
      <DataTable currency={currency} noun="orders" empty="No order here." sort={{ column: 7, down: false }}
        columns={[{ label: "Order", kind: "text" }, { label: "Customer", kind: "text" }, { label: "Date", kind: "date" }, { label: "Invoice", kind: "text", empty: "None yet" }, ...MONEY, { label: "Lines that differ", kind: "count", empty: "Not compared" }]}
        rows={view.rows.map((o) => ({ key: o.key, href: `/orders/${o.key}`, note: o.po ? `PO ${o.po}` : undefined, cells: [o.label, o.customer, o.day, o.invoices.length > 0 ? o.invoices.join(", ") : null, ...cells(o), o.compared ? o.differing : null] }))}
        total={view.id === "" && !person ? ["Total", null, null, null, ...totalCells(r)] : undefined} />
    </ReportCard>
  );
}

function Lines({ r, sp, link, money, currency }: { r: OrderReportData; sp: Params; link: LinkTo; money: Money; currency: string }) {
  const all = differing(r);
  // From the Products tab: every line of one product, whatever the reason.
  const product = sp.show ? r.products.find((p) => p.key === sp.show) : undefined;
  const own = product ? r.lines.filter((l) => l.productKey === product.key) : all;
  const reasons = REASONS.filter((k) => own.some((l) => l.reasons.includes(k)));
  const reason = reasons.find((k) => k === sp.reason) as Reason | undefined;
  const unlinked = sp.reason === "unlinked" && !product;
  const rows = reason ? own.filter((l) => l.reasons.includes(reason)) : own;
  const amount = (l: LineResult) => (reason ? (l.parts[reason] ?? 0) : l.difference);
  const keep: Record<string, string> = product ? { show: product.key } : {};
  const total = Math.round(rows.reduce((s, l) => s + amount(l), 0) * 100) / 100;
  return (
    <ReportCard title={unlinked ? "Invoiced, but not on the order" : product ? product.label : "Lines that differ"} sub={unlinked ? `${plural(r.unlinked.length, "line")}, ${money(r.unlinkedValue)}` : `${plural(rows.length, "line")}, ${money(total)}`}>
      <div className="mb-3 flex flex-wrap gap-1.5" data-print-hide>
        <Link href={link("lines", keep)} aria-current={!reason && !unlinked ? "true" : undefined} className={chip(!reason && !unlinked)}>All ({own.length})</Link>
        {reasons.map((k) => <Link key={k} href={link("lines", { ...keep, reason: k })} aria-current={k === reason ? "true" : undefined} className={chip(k === reason)}>{REASON_NAMES[k]} ({own.filter((l) => l.reasons.includes(k)).length})</Link>)}
        {!product && r.unlinked.length > 0 ? <Link href={link("lines", { reason: "unlinked" })} aria-current={unlinked ? "true" : undefined} className={chip(unlinked)}>Not on the order ({r.unlinked.length})</Link> : null}
        {product ? <Link href={link("lines")} className={chip(false)}>Every product</Link> : null}
      </div>
      {unlinked ? (
        <DataTable currency={currency} noun="lines" empty="No such line." sort={{ column: 6, down: true }}
          columns={[{ label: "Product on the invoice", kind: "text" }, { label: "Invoice", kind: "text" }, { label: "Order", kind: "text" }, { label: "Customer", kind: "text" }, { label: "Quantity", kind: "count" }, { label: "Unit", kind: "text" }, { label: "Invoiced", kind: "money" }]}
          rows={r.unlinked.map((u, i) => ({ key: `${u.invoice}|${i}`, href: `/orders/${u.orderId}`, cells: [u.product, u.invoice, u.reference, u.customer, Number(u.quantity), u.unit, Number(u.value)] }))} />
      ) : (
        <DataTable currency={currency} noun="lines" empty="No line differs." sort={{ column: 8, down: false }}
          columns={[{ label: "Product", kind: "text" }, { label: "Order", kind: "text" }, { label: "Customer", kind: "text" }, { label: "Unit", kind: "text" }, { label: "Ordered", kind: "count" }, { label: "Invoiced", kind: "count" }, { label: "Order price", kind: "money", empty: "None" }, { label: "Invoice price", kind: "money", empty: "Not invoiced" }, { label: reason ? REASON_NAMES[reason] : "Difference", kind: "money", signed: true }, { label: "Why", kind: "text" }]}
          rows={rows.map((l) => ({ key: l.key, href: `/orders/${l.orderId}`, cells: [l.product, l.reference, l.customer, l.unit, l.ordered, l.invoiced, l.orderPrice, l.invoicePrice, amount(l), [l.reasons.map((k) => REASON_NAMES[k]).join(", "), l.note].filter(Boolean).join(". ")] }))}
          total={["Total", null, null, null, null, null, null, null, total, null]} />
      )}
    </ReportCard>
  );
}
