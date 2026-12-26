import { producePicture } from "@/lib/insights/produce";
import type { BridgeStep, ProductTotal, Summary } from "@/lib/insights/core";

/** Milestone 59 -- the order-vs-invoice charts. Server-rendered; every figure is written out, colour is never alone. */
export const usd = (currency: string, v: string | number) => {
  const n = Number(v);
  return `${n < 0 ? "-" : ""}${currency === "USD" ? "$" : `${currency} `}${Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
export const signedMoney = (currency: string, v: string) => (Number(v) > 0 ? `+${usd(currency, v)}` : usd(currency, v));

export function Pic({ name, size = 28 }: { name: string; size?: number }) {
  // Decorative: the product name is always next to it.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={producePicture(name)} alt="" width={size} height={size} loading="lazy" className="shrink-0 drop-shadow-sm" />;
}

/** Order value to invoice value, with the products and quantities behind every step. */
export function Bridge({ summary, currency, maxProducts }: { summary: Summary; currency: string; /** Summary views only; the full page lists every product. */ maxProducts?: number }) {
  const start = Number(summary.orderValue);
  const steps = summary.bridge.map((step, i) => {
    const from = summary.bridge.slice(0, i).reduce((sum, s) => sum + Number(s.amount), start);
    return { step, from, to: from + Number(step.amount) };
  });
  const scale = Math.max(start, Number(summary.invoiceValue), ...steps.map((s) => Math.max(s.from, s.to)), 1);
  const bar = (from: number, to: number, colour: string) => (
    <div className="relative h-5 w-full rounded bg-[#EEF1EE]" aria-hidden>
      <div className="absolute inset-y-0 rounded" style={{ left: `${(Math.max(0, Math.min(from, to)) / scale) * 100}%`, width: `${Math.max(0.6, (Math.abs(to - from) / scale) * 100)}%`, background: colour }} />
    </div>
  );
  const total = (label: string, value: string, colour: string) => (
    <li className="grid grid-cols-1 items-center gap-2 py-3 sm:grid-cols-[180px_1fr_130px]">
      <span className="text-sm font-bold text-[#17251E]">{label}</span>
      {bar(0, Number(value), colour)}
      <span className="text-right text-base font-extrabold tabular-nums text-[#17251E]">{usd(currency, value)}</span>
    </li>
  );
  return (
    <ol className="divide-y divide-[#EEF1EE]">
      {total("Order value", summary.orderValue, "#173D2E")}
      {steps.map(({ step, from, to }) => (
        <li key={step.key} className="py-3">
          <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[180px_1fr_130px]">
            <span className="text-sm font-semibold text-[#17251E]">{Number(step.amount) < 0 ? "▼" : "▲"} {step.label}</span>
            {bar(from, to, Number(step.amount) < 0 ? "#B42318" : "#B7791F")}
            <span className={`text-right text-sm font-bold tabular-nums ${Number(step.amount) < 0 ? "text-red-800" : "text-amber-800"}`}>{signedMoney(currency, step.amount)}</span>
          </div>
          <StepProducts step={step} currency={currency} max={maxProducts} />
        </li>
      ))}
      {total("Invoice value", summary.invoiceValue, "#2563EB")}
    </ol>
  );
}

function StepProducts({ step, currency, max }: { step: BridgeStep; currency: string; max?: number }) {
  const shown = max ? step.items.slice(0, max) : step.items;
  const rest = step.items.length - shown.length;
  return (
    <ul className="mt-2 flex flex-wrap gap-2 sm:pl-[188px]">
      {shown.map((i) => (
        <li key={`${i.product}|${i.unit}`} className="flex items-center gap-1.5 rounded-lg border border-[#E3E8E3] bg-white px-2 py-1 text-[11px] text-[#17251E]">
          <Pic name={i.product} size={22} />
          <span className="font-semibold">{i.product}</span>
          <span className="tabular-nums text-[#4B5A50]">{step.key === "price" ? "" : `${i.quantity} ${i.unit} · `}{signedMoney(currency, i.amount)}</span>
        </li>
      ))}
      {rest > 0 ? <li className="self-center text-[11px] font-semibold text-[#4B5A50]">and {rest} more product{rest === 1 ? "" : "s"} (full list on Order vs invoice)</li> : null}
    </ul>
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

/** Ordered against invoiced, product by product: quantities and money written on every row. */
export function ProductBars({ products, currency }: { products: ProductTotal[]; currency: string }) {
  const max = Math.max(1, ...products.map((p) => Math.max(Number(p.orderValue), Number(p.invoiceValue))));
  const row = (label: string, quantity: string, value: string, colour: string) => (
    <div className="grid grid-cols-[64px_1fr_150px] items-center gap-2 text-[11px] text-[#17251E]">
      <span className="text-[#4B5A50]">{label}</span>
      <div className="h-3 rounded bg-[#EEF1EE]" aria-hidden><div className="h-3 rounded" style={{ width: `${(Number(value) / max) * 100}%`, background: colour }} /></div>
      <span className="text-right font-semibold tabular-nums">{quantity} · {usd(currency, value)}</span>
    </div>
  );
  return (
    <ul className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
      {products.map((p) => (
        <li key={`${p.product}|${p.unit}`} className="flex gap-3">
          <Pic name={p.product} size={44} />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-xs font-bold text-[#17251E]">
              {p.product}
              {Number(p.difference) !== 0 ? <span className={`ml-2 font-semibold ${Number(p.difference) < 0 ? "text-red-800" : "text-amber-800"}`}>{Number(p.difference) < 0 ? "▼" : "▲"} {signedMoney(currency, p.difference)}</span> : null}
            </p>
            {row("Ordered", `${p.ordered} ${p.unit}`, p.orderValue, "#173D2E")}
            {row("Invoiced", `${p.invoiced} ${p.unit}`, p.invoiceValue, "#2563EB")}
          </div>
        </li>
      ))}
    </ul>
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
