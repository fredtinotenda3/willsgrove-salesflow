import Link from "next/link";
import { redirect } from "next/navigation";
import { Download, X } from "lucide-react";
import { Trail } from "@/components/system/trail";
import { CardTabs } from "@/components/money/card-tabs";
import { Figures } from "@/components/money/step-bars";
import { getCurrentUser } from "@/lib/auth/current-user";
import { getDeliveryReturnSummary } from "@/lib/lost-sales/delivery-returns";
import { productsForShare, shortageFindings, type ShortageHeat, type ShortCustomer, type ShortProduct } from "@/lib/lost-sales/shortage-report";
import { getShortageReport, parseShortageFilters, type ShortageData, type ShortageFilters } from "@/lib/lost-sales/shortage-report-queries";
import { dayText, moneyText, quantityText } from "@/lib/lost-sales/shortage-text";
import { prisma } from "@/lib/prisma";
import Sidebar from "../../components/sidebar";
import { Concentration, OverTime } from "./_components/graphs";
import { LinesTable, ProductsTable } from "./_components/tables";

/**
 * Milestone 90 -- lost sales in five questions: how much, when, which products, which customers, and is it repeating.
 * All from one list of compared order lines (lib/lost-sales/shortage-report.ts), so every part adds up to the total.
 * Claims and returns have their own pages; returned goods are one linked figure here because they are a different loss.
 */
export const instant = false;

const card = "rounded-xl border border-[#E8EBE6] bg-white p-5";
const title = "text-sm font-bold text-[#17251E]";
const link = "font-semibold text-[#173D2E] hover:underline";
const DAY_MS = 86_400_000;
const MAX_LINES = 1000;
const TOP = 10;

type Query = Partial<Record<"dateFrom" | "dateTo" | "customerId" | "productId" | "currency" | "period", string | null>>;

export default async function LostSalesAnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const params = await searchParams;
  const get = (key: string) => { const v = params[key]; return Array.isArray(v) ? v[0] : v; };
  const f = parseShortageFilters(get);
  const failed = (what: string) => (error: unknown) => { console.error(`Lost sales page, ${what} failed:`, error); return null; };
  const range = { gte: new Date(`${f.from}T00:00:00+02:00`), lt: new Date(new Date(`${f.to}T00:00:00+02:00`).getTime() + DAY_MS) };
  const [data, returned, customers, picked] = await Promise.all([
    getShortageReport(f).catch(failed("report")),
    getDeliveryReturnSummary({ includeDemo: false, dateRange: range, customerId: f.customerId, productId: f.productId }).catch(failed("returned goods")),
    prisma.customer.findMany({ where: { isDemo: false, orders: { some: { isDemo: false } } }, orderBy: { name: "asc" }, take: 1000, select: { id: true, name: true } }),
    f.productId ? prisma.product.findUnique({ where: { id: f.productId }, select: { itemName: true } }) : null,
  ]);
  const href = (change: Query) => {
    const q = new URLSearchParams();
    const all: Query = { dateFrom: f.from, dateTo: f.to, customerId: f.customerId, productId: f.productId, currency: f.currency === "USD" ? null : f.currency, period: get("period") ? f.period : null, ...change };
    for (const [k, v] of Object.entries(all)) if (v) q.set(k, v);
    return `/lost-sales/analytics?${q}`;
  };
  const customerName = f.customerId ? (customers.find((c) => c.id === f.customerId)?.name ?? "this customer") : null;
  const field = "h-8 rounded-lg border border-[#C9D5C3] bg-white px-2 text-xs text-[#17251E]";

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex min-h-19 flex-wrap items-center justify-between gap-3 border-b border-[#E8EBE6] bg-white py-3 pl-20 pr-4 md:px-6">
          <div>
            <Trail parts={["Results", "Lost sales", "Analytics"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Lost sales analytics</h2>
          </div>
          <a href={href({}).replace("/lost-sales/analytics?", "/api/lost-sales/shortages/export?")} className="inline-flex items-center gap-1.5 rounded-lg border border-[#C9D5C3] px-3 py-1.5 text-xs font-semibold text-[#173D2E] hover:bg-[#F1F6F2]"><Download size={13} aria-hidden /> CSV</a>
        </header>

        <div className="space-y-4 p-4 lg:p-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <nav aria-label="Dates" className="flex flex-wrap gap-1.5">
              {ranges(f.to).map((r) => {
                const on = r.from === f.from && r.to === f.to;
                return <Link key={r.label} href={href({ dateFrom: r.from, dateTo: r.to, period: null })} aria-current={on ? "true" : undefined} className={`rounded-full border px-3 py-1 text-xs font-semibold ${on ? "border-[#173D2E] bg-[#173D2E] text-white" : "border-[#D5DCD5] bg-white text-[#26352D] hover:bg-[#F1F6F2]"}`}>{r.label}</Link>;
              })}
            </nav>
            <form method="get" className="flex flex-wrap items-end gap-2">
              {f.productId ? <input type="hidden" name="productId" value={f.productId} /> : null}
              <label className="grid gap-0.5 text-[11px] font-semibold text-[#5E6B63]">From<input type="date" name="dateFrom" defaultValue={f.from} className={field} /></label>
              <label className="grid gap-0.5 text-[11px] font-semibold text-[#5E6B63]">To<input type="date" name="dateTo" defaultValue={f.to} className={field} /></label>
              <label className="grid gap-0.5 text-[11px] font-semibold text-[#5E6B63]">Customer
                <select name="customerId" defaultValue={f.customerId ?? ""} className={`${field} w-52`}><option value="">All customers</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              </label>
              <label className="grid gap-0.5 text-[11px] font-semibold text-[#5E6B63]">Currency<select name="currency" defaultValue={f.currency} className={field}><option>USD</option><option>ZWG</option></select></label>
              <button type="submit" className="h-8 rounded-lg bg-[#173D2E] px-4 text-xs font-semibold text-white hover:brightness-110">Show</button>
            </form>
          </div>

          {customerName || f.productId ? (
            <p className="flex flex-wrap items-center gap-2 text-xs text-[#5E6B63]">
              Only
              {customerName ? <Link href={href({ customerId: null })} className="inline-flex items-center gap-1 rounded-full bg-[#E8F0EA] px-2.5 py-1 font-semibold text-[#173D2E]">{customerName}<X size={12} aria-label="Remove customer" /></Link> : null}
              {f.productId ? <Link href={href({ productId: null })} className="inline-flex items-center gap-1 rounded-full bg-[#E8F0EA] px-2.5 py-1 font-semibold text-[#173D2E]">{picked?.itemName ?? "one product"}<X size={12} aria-label="Remove product" /></Link> : null}
            </p>
          ) : null}

          {data === null ? <p role="alert" className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">These figures could not be loaded. Try again.</p> : <Report data={data} f={f} href={href} returned={returned} />}
        </div>
      </main>
    </div>
  );
}

/** Ranges that end on the day shown, so stepping between them compares like with like. */
function ranges(to: string) {
  const back = (days: number) => new Date(Date.parse(`${to}T00:00:00Z`) - (days - 1) * DAY_MS).toISOString().slice(0, 10);
  return [
    { label: "7 days", from: back(7), to },
    { label: "30 days", from: back(30), to },
    { label: "90 days", from: back(90), to },
    { label: `${to.slice(0, 4)} so far`, from: `${to.slice(0, 4)}-01-01`, to },
  ];
}

function Report({ data, f, href, returned }: { data: ShortageData; f: ShortageFilters; href: (change: Query) => string; returned: Awaited<ReturnType<typeof getDeliveryReturnSummary>> | null }) {
  const { totals: t, before } = data;
  const money = (v: number) => moneyText(f.currency, v);
  const waiting = data.waiting > 0 ? (
    <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
      {data.waiting} order{data.waiting === 1 ? " is" : "s are"} not compared with an invoice yet, so what was short on {data.waiting === 1 ? "it" : "them"} is not known and not counted here. <Link href="/invoicing" className="font-semibold underline">Compare orders</Link>
    </p>
  ) : null;
  if (t.orders === 0 || t.ordersShort === 0) {
    return (
      <>
        {waiting}
        <section className={`${card} py-12 text-center`}>
          <p className="text-sm font-bold text-[#17251E]">{t.orders === 0 ? "No compared orders in these dates" : `Nothing was short on ${t.orders} compared order${t.orders === 1 ? "" : "s"}`}</p>
          <p className="mt-1 text-xs text-[#5E6B63]">{t.orders === 0 ? "Lost sales are counted when an order is compared with its SAP invoice. Choose other dates, or compare the orders that are waiting." : `${dayText(f.from)} to ${dayText(f.to)}`}</p>
        </section>
      </>
    );
  }
  const change = before.orders > 0 && before.lostPercent !== null && t.lostPercent !== null ? Math.round((t.lostPercent - before.lostPercent) * 10) / 10 : null;
  const back = returned?.byCurrency.find((c) => c.currencyCode === f.currency);
  const findings = shortageFindings(data, money);
  const half = productsForShare(data.products, 50);
  const shown = data.lines.slice(0, MAX_LINES);

  return (
    <>
      {waiting}
      {data.truncated ? <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">Too many order lines for one page: the oldest are left out. Choose fewer days.</p> : null}
      {t.unpriced > 0 ? <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">{t.unpriced} short line{t.unpriced === 1 ? " has" : "s have"} no price, so the real loss is higher.</p> : null}

      <Figures
        items={[
          { label: "Lost sales", value: money(t.lost), hint: `of ${money(t.asked)} asked for`, tone: "bad" },
          { label: "Not supplied", value: t.lostPercent === null ? "—" : `${t.lostPercent}%`, hint: change === null ? "By value; no earlier orders to compare" : change === 0 ? "Same as the period before" : `${Math.abs(change)} points ${change > 0 ? "worse" : "better"} than the period before` },
          { label: "Orders short", value: `${t.ordersShort} of ${t.orders}`, hint: "Compared orders" },
          { label: "Products short", value: String(data.products.length) },
          { label: "Customers short", value: `${t.customersShort} of ${t.customers}` },
        ]}
      />

      <div className="grid gap-4 *:min-w-0 xl:grid-cols-[1.7fr_1fr]">
        <section className={card} aria-labelledby="over-time">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 id="over-time" className={title}>What was asked for, by order date</h3>
            <nav aria-label="Group by" className="flex gap-1">
              {(["day", "week", "month"] as const).map((p) => <Link key={p} href={href({ period: p })} scroll={false} aria-current={f.period === p ? "true" : undefined} className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${f.period === p ? "bg-[#173D2E] text-white" : "bg-[#F1F4F1] text-[#26352D] hover:bg-[#E3E8E3]"}`}>{p === "day" ? "Daily" : p === "week" ? "Weekly" : "Monthly"}</Link>)}
            </nav>
          </div>
          <OverTime points={data.points} currency={f.currency} />
        </section>
        <section className={card} aria-labelledby="findings">
          <h3 id="findings" className={`${title} mb-3`}>What this says</h3>
          <ul className="space-y-3 text-[13px] leading-relaxed text-[#26352D]">{findings.map((x) => <li key={x} className="border-l-2 border-[#B42318] pl-3">{x}</li>)}</ul>
          {back && Number(back.value) > 0 ? <p className="mt-4 border-t border-[#EEF1EE] pt-3 text-xs text-[#5E6B63]">Also {money(Number(back.value))} of goods came back at delivery in these dates. They are not in the lost sales above. <Link href="/lost-sales/returned-goods" className={link}>Returned goods</Link></p> : null}
        </section>
      </div>

      <div className={`grid gap-4 *:min-w-0 empty:hidden ${data.products.length > 1 && data.customers.length > 1 ? "xl:grid-cols-2" : ""}`}>
        {data.products.length > 1 ? (
          <section className={card} aria-labelledby="products">
            <h3 id="products" className={`${title} mb-4`}>Products that cost the most</h3>
            <RankedProducts products={data.products.slice(0, TOP)} money={money} href={href} />
          </section>
        ) : null}
        <div className="grid content-start gap-4 empty:hidden">
          {data.customers.length > 1 ? (
            <section className={card} aria-labelledby="customers">
              <h3 id="customers" className={`${title} mb-1`}>Customers short the most</h3>
              <p className="mb-4 text-xs text-[#5E6B63]">Bar: what each asked for. Red: what it did not get.</p>
              <Customers customers={data.customers.slice(0, 8)} money={money} href={href} />
            </section>
          ) : null}
          {data.products.length > 4 ? (
            <section className={card} aria-labelledby="concentration">
              <h3 id="concentration" className={`${title} mb-2`}>{half} of {data.products.length} products make half the loss</h3>
              <Concentration products={data.products} half={half} />
            </section>
          ) : null}
        </div>
      </div>

      {data.heat ? (
        <section className={card} aria-labelledby="heat">
          <h3 id="heat" className={title}>Is it repeating?</h3>
          <p className="mb-4 mt-1 text-xs text-[#5E6B63]">Loss by order date for the costliest products. A row that stays dark is short again and again. White: ordered and supplied. Dot: not ordered.</p>
          <Heat heat={data.heat} money={money} />
        </section>
      ) : null}

      <CardTabs
        title="Everything that was short"
        tabs={[
          { key: "products", label: `By product (${data.products.length})`, content: <ProductsTable products={data.products} currency={f.currency} total={t.lost} /> },
          { key: "lines", label: `By order line (${data.lines.length})`, content: <>{data.lines.length > MAX_LINES ? <p className="mb-3 text-xs text-[#5E6B63]">The {MAX_LINES} costliest lines. The CSV has all of them.</p> : null}<LinesTable lines={shown} currency={f.currency} /></> },
        ]}
      />
    </>
  );
}

function RankedProducts({ products, money, href }: { products: ShortProduct[]; money: (v: number) => string; href: (change: Query) => string }) {
  const most = Math.max(...products.map((p) => p.lost), 1);
  return (
    <ol className="space-y-3">
      {products.map((p, i) => (
        <li key={p.key} className="grid grid-cols-[1.25rem_1fr] gap-x-2 text-xs text-[#17251E]">
          <span className="tabular-nums text-[#5E6B63]">{i + 1}</span>
          <div className="min-w-0">
            <p className="flex items-baseline justify-between gap-3">
              {p.productId ? <Link href={href({ productId: p.productId })} className="min-w-0 truncate font-semibold hover:underline" title={`Only ${p.product}`}>{p.product}</Link> : <span className="min-w-0 truncate font-semibold">{p.product}</span>}
              <span className="shrink-0 font-bold tabular-nums">{money(p.lost)}</span>
            </p>
            <span className="mt-1 block h-2 rounded-full bg-[#F1F4F1]" aria-hidden><span className="block h-full rounded-full bg-[#B42318]" style={{ width: `${Math.max(0.5, (p.lost / most) * 100)}%` }} /></span>
            <p className="mt-1 text-[11px] text-[#5E6B63]">{quantityText(p.short, p.unit)} of {quantityText(p.ordered, p.unit)} not supplied, on {p.ordersShort} of {p.orders} order{p.orders === 1 ? "" : "s"}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Customers({ customers, money, href }: { customers: ShortCustomer[]; money: (v: number) => string; href: (change: Query) => string }) {
  const most = Math.max(...customers.map((c) => c.asked), 1);
  return (
    <ol className="space-y-3">
      {customers.map((c) => (
        <li key={c.customerId} className="text-xs text-[#17251E]">
          <p className="flex items-baseline justify-between gap-3">
            <Link href={href({ customerId: c.customerId })} className="min-w-0 truncate font-semibold hover:underline" title={c.customer}>{c.customer}</Link>
            <span className="shrink-0 tabular-nums"><span className="font-bold">{money(c.lost)}</span>{c.lostPercent === null ? null : <span className="ml-2 inline-block w-11 text-right text-[#5E6B63]">{c.lostPercent}%</span>}</span>
          </p>
          <span className="mt-1 flex h-2 gap-px overflow-hidden rounded-full" style={{ width: `${Math.max(2, (c.asked / most) * 100)}%` }} aria-hidden>
            <span className="bg-[#B42318]" style={{ width: `${c.lostPercent ?? 0}%` }} /><span className="flex-1 bg-[#AFC7B7]" />
          </span>
        </li>
      ))}
    </ol>
  );
}

/** One hue, light to dark, with the money written in every cell. */
const SHADES = [["#FCE9E6", "#17251E"], ["#F5C1B9", "#17251E"], ["#E58A7D", "#17251E"], ["#C8412F", "#FFFFFF"], ["#8E1B12", "#FFFFFF"]] as const;

function Heat({ heat, money }: { heat: ShortageHeat; money: (v: number) => string }) {
  const shade = (v: number) => SHADES[Math.min(SHADES.length - 1, Math.floor(Math.sqrt(v / heat.max) * SHADES.length))]!;
  return (
    <div className="relative overflow-x-auto">
      <div role="table" aria-label="Loss by product and order date" className="grid min-w-max gap-0.5 text-[11px] tabular-nums" style={{ gridTemplateColumns: `minmax(170px, 230px) repeat(${heat.columns.length}, minmax(56px, 1fr))` }}>
        <div role="row" className="contents">
          <span role="columnheader" className="sr-only">Product</span><span aria-hidden />
          {heat.columns.map((c) => <span role="columnheader" key={c.bucket} className="px-1 pb-1 text-center font-semibold text-[#5E6B63]">{c.label.replace(/^(\d\d \w{3}) \d{4}$/, "$1")}</span>)}
        </div>
        {heat.rows.map((r) => (
          <div role="row" key={r.key} className="contents">
            <span role="rowheader" className="sticky left-0 truncate bg-white py-2 pr-3 text-xs font-semibold text-[#17251E]" title={r.product}>{r.product}</span>
            {r.cells.map((c, i) => {
              const [bg, ink] = c.lost > 0 ? shade(c.lost) : ["#FFFFFF", "#5E6B63"];
              return <span role="cell" key={heat.columns[i]!.bucket} title={`${r.product}, ${heat.columns[i]!.label}: ${c.lost > 0 ? money(c.lost) : c.ordered ? "supplied" : "not ordered"}`} className={`grid place-items-center rounded px-1 py-2 ${c.lost > 0 ? "" : "border border-[#EEF1EE]"}`} style={{ background: bg, color: ink }}>{c.lost > 0 ? Math.round(c.lost).toLocaleString("en-GB") : c.ordered ? <span className="sr-only">supplied</span> : <>·<span className="sr-only">not ordered</span></>}</span>;
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
