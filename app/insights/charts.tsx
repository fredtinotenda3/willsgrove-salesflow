import { StepBars } from "@/components/money/step-bars";
import { productRows } from "@/lib/insights/product-rows";
import type { Summary } from "@/lib/insights/core";
import { ProductTable } from "./product-table";

/** Milestone 59 -- the order-vs-invoice charts. Server-rendered; every figure is written out, colour is never alone. */
export const usd = (currency: string, v: string | number) => {
  const n = Number(v);
  return `${n < 0 ? "-" : ""}${currency === "USD" ? "$" : `${currency} `}${Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
export const signedMoney = (currency: string, v: string) => (Number(v) > 0 ? `+${usd(currency, v)}` : usd(currency, v));

/** Order value to invoice value, one line per reason. The products behind each reason are in ProductTable. */
export function Bridge({ summary, currency }: { summary: Summary; currency: string }) {
  return (
    <StepBars
      label="From order value to invoice value"
      money={(v) => usd(currency, v)}
      steps={[
        { key: "order", label: "Ordered", kind: "total", tone: "sales", amount: Number(summary.orderValue) },
        ...summary.bridge.map((s) => ({ key: s.key, label: s.label, kind: "change" as const, amount: Number(s.amount), hint: `${s.items.length} product${s.items.length === 1 ? "" : "s"}` })),
        { key: "invoice", label: "Invoiced", kind: "result", tone: "invoice", amount: Number(summary.invoiceValue) },
      ]}
    />
  );
}

/** The products table for a summary, ready to filter by reason. */
export function Products({ summary, currency }: { summary: Summary; currency: string }) {
  return <ProductTable rows={productRows(summary)} reasons={summary.bridge.map((s) => ({ key: s.key, label: s.label, amount: s.amount }))} totals={{ orderValue: summary.orderValue, invoiceValue: summary.invoiceValue, difference: summary.variance }} currency={currency} />;
}

/** The few products that cost the most in short supply. The rest are one click away. */
export function TopShort({ summary, currency, max = 5 }: { summary: Summary; currency: string; max?: number }) {
  const short = summary.bridge.find((s) => s.key === "short");
  if (!short) return <p className="text-xs text-[#5E6B63]">Everything ordered was supplied.</p>;
  const top = short.items.slice(0, max);
  const most = Math.max(...top.map((i) => Math.abs(Number(i.amount))), 1);
  return (
    <ol className="space-y-2.5">
      {top.map((i) => (
        <li key={`${i.product}|${i.unit}`} className="text-xs text-[#17251E]">
          <span className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate font-semibold" title={i.product}>{i.product}</span>
            <span className="shrink-0 tabular-nums"><span className="text-[#5E6B63]">{i.quantity.replace("-", "")} {i.unit}</span> <span className="ml-2 inline-block w-20 text-right font-semibold">{usd(currency, Math.abs(Number(i.amount)))}</span></span>
          </span>
          <span className="mt-1 block h-1.5 rounded-full bg-[#F1F4F1]" aria-hidden><span className="block h-full rounded-full bg-[#B42318]" style={{ width: `${(Math.abs(Number(i.amount)) / most) * 100}%` }} /></span>
        </li>
      ))}
    </ol>
  );
}

export function Donut({ summary, currency }: { summary: Summary; currency: string }) {
  const pct = summary.fulfilmentPercent === null ? null : Number(summary.fulfilmentPercent);
  const r = 52;
  const c = 2 * Math.PI * r;
  const short = summary.bridge.find((s) => s.key === "short");
  return (
    <figure className="flex flex-col items-center gap-3">
      <svg viewBox="0 0 140 140" className="h-44 w-44" role="img" aria-label={pct === null ? "Fulfilment not available" : `${pct}% of the order value was supplied`}>
        <circle cx="70" cy="70" r={r} fill="none" stroke={pct === null ? "#E5E7E5" : "#F3B4AC"} strokeWidth="18" />
        {pct !== null ? <circle cx="70" cy="70" r={r} fill="none" stroke="#1F7A4D" strokeWidth="18" strokeDasharray={`${(pct / 100) * c} ${c}`} transform="rotate(-90 70 70)" /> : null}
        <text x="70" y="70" textAnchor="middle" fontSize="22" fontWeight="800" fill="#17251E">{pct === null ? "—" : `${pct}%`}</text>
        <text x="70" y="86" textAnchor="middle" fontSize="9" fill="#5E6B63">supplied</text>
      </svg>
      <figcaption className="text-center text-xs text-[#4B5A50]">
        <span className="block font-semibold">{summary.linesSupplied} of {summary.lines} order lines supplied in full</span>
        <span className="block">Short supply: {usd(currency, short ? Math.abs(Number(short.amount)) : 0)}</span>
      </figcaption>
    </figure>
  );
}

export function Trend({ points, currency }: { points: { date: string; orderValue: string; invoiceValue: string }[]; currency: string }) {
  const max = Math.max(1, ...points.map((p) => Math.max(Number(p.orderValue), Number(p.invoiceValue))));
  return (
    <div className="overflow-x-auto">
      <ul className="flex min-w-full items-end gap-5 pt-2">
        {points.map((p) => (
          <li key={p.date} className="flex min-w-[96px] flex-col items-center gap-1 text-[10px] text-[#17251E]">
            <div className="flex h-40 items-end gap-1.5" aria-hidden>
              <div className="w-6 rounded-t bg-[#173D2E]" style={{ height: `${(Number(p.orderValue) / max) * 100}%` }} />
              <div className="w-6 rounded-t bg-[#2563EB]" style={{ height: `${(Number(p.invoiceValue) / max) * 100}%` }} />
            </div>
            <span className="font-semibold">{p.date ? new Date(`${p.date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" }) : "No date"}</span>
            <span className="tabular-nums">Order {usd(currency, p.orderValue)}</span>
            <span className="tabular-nums">Invoice {usd(currency, p.invoiceValue)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
