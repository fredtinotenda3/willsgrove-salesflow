import Link from "next/link";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import type { InsightData, TripMoney } from "@/lib/insights/queries";
import { ROW_STATUS_LABELS, STAGE_LABELS, type InsightOrder, type InsightRow } from "@/lib/insights/core";
import { Bridge, Donut, Pic, ProductBars, Trend, signedMoney, usd } from "./charts";

/** Milestone 59 -- headline figures, shared by the Order vs invoice page and the dashboard. */
export function Headline({ data, currency }: { data: InsightData; currency: string }) {
  const s = data.summary;
  const card = (label: string, value: string, hint: string, accent: string) => (
    <div className="rounded-xl border border-[#E3E8E3] bg-white p-4" style={{ borderTopColor: accent, borderTopWidth: 3 }}>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5E6B63]">{label}</p>
      <p className="mt-1 text-2xl font-extrabold tabular-nums text-[#17251E]">{value}</p>
      <p className="mt-1 text-[11px] text-[#5E6B63]">{hint}</p>
    </div>
  );
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {card("Order value", usd(currency, s.orderValue), `${data.orders.length} invoiced order${data.orders.length === 1 ? "" : "s"}, ${s.lines} lines`, "#173D2E")}
      {card("Invoice value", usd(currency, s.invoiceValue), "SAP invoices, excl. VAT", "#2563EB")}
      {card("Variance", signedMoney(currency, s.variance), s.variancePercent === null ? "No order value" : `${s.variancePercent}% against the order`, Number(s.variance) < 0 ? "#B42318" : "#B7791F")}
      {card("Fulfilment", s.fulfilmentPercent === null ? "—" : `${s.fulfilmentPercent}%`, "By value, at order prices", "#1F7A4D")}
      {card("Exceptions", String(s.exceptions), "Lines that differ", "#B42318")}
    </div>
  );
}

const panel = "rounded-xl border border-[#E3E8E3] bg-white p-4 sm:p-5";
const heading = "mb-3 text-sm font-bold text-[#17251E]";

export function Board({ data, currency, canSeeCosts }: { data: InsightData; currency: string; canSeeCosts: boolean }) {
  const s = data.summary;
  const top = data.orders
    .flatMap((o) => o.rows.filter((r) => r.status !== "MATCHED").map((r) => ({ o, r, money: Math.abs(Number(r.invoiceValue) - Number(r.orderValue ?? 0)) })))
    .sort((a, b) => b.money - a.money)
    .slice(0, 6);
  return (
    <div className="space-y-4">
      <Headline data={data} currency={currency} />
      <div className="grid items-start gap-4 xl:grid-cols-[2fr_1fr]">
        <section className={panel} aria-labelledby="bridge">
          <h3 id="bridge" className={heading}>From order to invoice: which products made the difference</h3>
          <Bridge summary={s} currency={currency} />
        </section>
        <div className="space-y-4">
          <section className={panel} aria-labelledby="fulfil">
            <h3 id="fulfil" className={heading}>Fulfilment</h3>
            <Donut summary={s} currency={currency} />
          </section>
          <section className={panel} aria-labelledby="top">
            <h3 id="top" className={heading}>Biggest exceptions</h3>
            {top.length === 0 ? <p className="text-xs text-[#5E6B63]">Every line matches.</p> : (
              <ul className="grid gap-2">
                {top.map(({ o, r }, i) => (
                  <li key={i} className="flex items-center gap-3 rounded-lg border border-[#E3E8E3] p-2">
                    <Pic name={r.product} size={40} />
                    <div className="min-w-0 text-[11px] text-[#17251E]">
                      <p className="font-bold">{r.product}</p>
                      <p>{ROW_STATUS_LABELS[r.status]}{r.variance && Number(r.variance) !== 0 ? ` · ${r.variance} ${r.unit}` : ""} · {signedMoney(currency, (Number(r.invoiceValue) - Number(r.orderValue ?? 0)).toFixed(2))}</p>
                      <p className="text-[#5E6B63]">{o.customerName}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
      <section className={panel} aria-labelledby="products">
        <h3 id="products" className={heading}>Products: ordered against invoiced ({s.products.length})</h3>
        <ProductBars products={s.products} currency={currency} />
      </section>
      <section className={panel} aria-labelledby="trend">
        <h3 id="trend" className={heading}>By invoice date: order value (dark) and invoice value (blue)</h3>
        <Trend points={data.trend} currency={currency} />
      </section>
      <section className="space-y-3" aria-labelledby="orders">
        <h3 id="orders" className="text-sm font-bold text-[#17251E]">Order by order</h3>
        {data.orders.map((o) => <OrderCard key={o.orderId} order={o} money={data.money.get(o.orderId)} currency={currency} canSeeCosts={canSeeCosts} />)}
      </section>
    </div>
  );
}

const STATUS_STYLE: Record<string, string> = {
  MATCHED: "bg-emerald-50 text-emerald-800",
  SHORT: "bg-red-50 text-red-800",
  NOT_INVOICED: "bg-red-50 text-red-800",
  EXCESS: "bg-amber-50 text-amber-900",
  PRICE: "bg-amber-50 text-amber-900",
  ADDITIONAL: "bg-sky-50 text-sky-900",
  UNIT: "bg-violet-50 text-violet-900",
  NO_PRICE: "bg-violet-50 text-violet-900",
};

function Status({ status }: { status: InsightRow["status"] }) {
  const Icon = status === "MATCHED" ? CheckCircle2 : AlertTriangle;
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ${STATUS_STYLE[status]}`}><Icon size={11} aria-hidden />{ROW_STATUS_LABELS[status]}</span>;
}

function OrderCard({ order: o, money, currency, canSeeCosts }: { order: InsightOrder; money: TripMoney | undefined; currency: string; canSeeCosts: boolean }) {
  const cell = "border border-[#DDE2DD] px-2.5 py-1.5 text-[#17251E]";
  const value = (v: string | null | undefined) => (v === null || v === undefined ? "Not known" : usd(currency, v));
  const differs = o.rows.filter((r) => r.status !== "MATCHED").length;
  return (
    <article className={panel}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-[#17251E]">{o.customerName}{o.customerPoReference ? ` · PO ${o.customerPoReference}` : ""}</p>
          <p className="text-[11px] text-[#5E6B63]">
            <Link href={`/orders/${o.orderId}`} className="font-semibold text-[#173D2E] underline">{o.reference}</Link> · Invoice {o.invoiceNumbers.join(", ")} ·{" "}
            {o.compared ? "Compared" : <Link href={`/invoicing/${o.orderId}`} className="font-semibold text-amber-900 underline">Not compared yet</Link>}
          </p>
        </div>
        <p className="rounded-full border border-[#C9D5C3] px-3 py-1 text-[11px] font-semibold text-[#173D2E]">
          {STAGE_LABELS[o.stage]}
          {o.trip ? <> · <Link href={`/trips/${o.trip.id}`} className="underline">{o.trip.reference}</Link></> : null}
        </p>
      </div>

      <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-3">
        {[["Order value", usd(currency, o.orderValue)], ["Invoice value", usd(currency, o.invoiceValue)], ["Variance", `${signedMoney(currency, o.variance)} · ${differs} line${differs === 1 ? " differs" : "s differ"}`]].map(([k, v]) => (
          <div key={k} className="rounded-lg bg-[#F6F8F6] px-3 py-2"><dt className="text-[10px] font-semibold uppercase text-[#5E6B63]">{k}</dt><dd className="font-bold tabular-nums text-[#17251E]">{v}</dd></div>
        ))}
      </dl>

      {o.trip && canSeeCosts && currency === "USD" ? (
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          <div className="rounded-lg border border-[#CFE3D5] bg-[#F3FAF5] p-3">
            <p className="text-[11px] font-bold uppercase text-[#1F5E3D]">Before the trip</p>
            <p className="mt-1 text-xs text-[#17251E]">Sales {value(money?.sales)} − goods cost {value(money?.goodsCost)}</p>
            <p className="text-lg font-extrabold tabular-nums text-[#17251E]">Goods margin {value(money?.before)}</p>
          </div>
          <div className="rounded-lg border border-[#E7C98A] bg-[#FFF8E7] p-3">
            <p className="text-[11px] font-bold uppercase text-[#7A5200]">After the trip{o.stage === "TRIP_SETTLED" ? "" : " (provisional)"}</p>
            <p className="mt-1 text-xs text-[#17251E]">Share of trip cost {value(money?.deliveryShare)}{money?.writeOff && Number(money.writeOff) > 0 ? ` · written off ${usd(currency, money.writeOff)}` : ""}</p>
            <p className={`text-lg font-extrabold tabular-nums ${Number(money?.contribution ?? 0) < 0 ? "text-red-800" : "text-[#17251E]"}`}>Contribution {value(money?.contribution)}</p>
            {money?.note ? <p className="text-[11px] text-amber-900">{money.note}</p> : null}
          </div>
        </div>
      ) : null}

      <details className="mt-3" open={differs > 0}>
        <summary className="cursor-pointer text-xs font-semibold text-[#173D2E]">Line by line ({o.rows.length})</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[860px] border-collapse text-[11px] tabular-nums">
            <thead>
              <tr className="bg-[#173D2E] text-left text-white">
                {["Product", "Ordered", "Invoiced", "Difference", "Order price", "Invoice price", "Order value", "Invoice value", "Status", "Note"].map((h) => <th key={h} scope="col" className="px-2.5 py-1.5">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {o.rows.map((r, i) => (
                <tr key={i} className="even:bg-[#F8FAF8]">
                  <th scope="row" className={`${cell} text-left font-semibold`}><span className="flex items-center gap-2"><Pic name={r.product} size={22} />{r.product}</span></th>
                  <td className={`${cell} text-right`}>{r.ordered === null ? "—" : `${r.ordered} ${r.unit}`}</td>
                  <td className={`${cell} text-right`}>{r.invoiced} {r.unit}</td>
                  <td className={`${cell} text-right font-semibold`}>{r.variance ?? "—"}</td>
                  <td className={`${cell} text-right`}>{r.orderPrice === null ? "—" : usd(currency, r.orderPrice)}</td>
                  <td className={`${cell} text-right`}>{r.invoicePrice === null ? "—" : usd(currency, r.invoicePrice)}</td>
                  <td className={`${cell} text-right`}>{r.orderValue === null ? "—" : usd(currency, r.orderValue)}</td>
                  <td className={`${cell} text-right`}>{usd(currency, r.invoiceValue)}</td>
                  <td className={cell}><Status status={r.status} /></td>
                  <td className={cell}>{r.note ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </article>
  );
}
