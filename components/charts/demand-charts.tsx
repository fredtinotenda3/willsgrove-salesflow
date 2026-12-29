import type { UnavailableProduct } from "@/lib/reporting/supply-shortfall-core";
import Link from "next/link";
import { ProductPicture } from "@/components/product-picture";
import { formatCurrencyAmount } from "@/lib/format/currency";
import type { OrderDay } from "@/lib/reporting/orders-by-day";

const BAR = "#1F7A4D";
const WEEKDAY = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" });
const LONG = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
const at = (day: string) => new Date(`${day}T00:00:00Z`);
const short = (n: number) => (n >= 1_000_000 ? `$${(n / 1_000_000).toFixed(1)}m` : n >= 1000 ? `$${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : `$${Math.round(n)}`);

/** Milestone 67 -- value of the orders taken each day. The best day and the latest are labelled; the rest show on hover or focus. */
export function OrdersByDayChart({ days }: { days: OrderDay[] }) {
  const max = Math.max(...days.map((d) => d.value), 0);
  if (max === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">No priced orders in these {days.length} days.</p>;
  const best = days.findIndex((d) => d.value === max);
  return (
    <figure>
      <ol className="flex h-40 items-end gap-0.5 border-b border-[#C3CCC4]" aria-label="Value of orders by day">
        {days.map((d, i) => (
          <li key={d.day} tabIndex={0} className="group relative flex h-full min-w-0 flex-1 flex-col justify-end outline-none" aria-label={`${LONG.format(at(d.day))}: ${d.orders} orders, ${formatCurrencyAmount("USD", d.value)}`}>
            {(i === best || i === days.length - 1) && d.value > 0 ? <span aria-hidden className="text-center text-[11px] font-semibold tabular-nums text-[#17251E]">{short(d.value)}</span> : null}
            <span aria-hidden className="mx-auto block w-full max-w-7 rounded-t transition group-hover:opacity-80 group-focus:opacity-80 motion-reduce:transition-none" style={{ height: `${(d.value / max) * 86}%`, minHeight: d.value > 0 ? 2 : 0, background: BAR }} />
            <span aria-hidden className={`pointer-events-none absolute bottom-full z-10 hidden w-max rounded-lg border border-[#DDE3DD] bg-white px-3 py-2 text-xs text-[#17251E] shadow-lg group-hover:block group-focus:block ${i < days.length / 2 ? "left-0" : "right-0"}`} style={{ marginBottom: "-3rem" }}>
              <span className="block font-semibold">{LONG.format(at(d.day))}</span>
              <span className="block tabular-nums">{formatCurrencyAmount("USD", d.value)} from {d.orders} order{d.orders === 1 ? "" : "s"}</span>
              {d.unpriced > 0 ? <span className="block text-amber-900">{d.unpriced} line(s) without a price not counted</span> : null}
            </span>
          </li>
        ))}
      </ol>
      <div aria-hidden className="mt-1 flex gap-0.5 text-center text-[10px] text-[#5E6B63]">
        {days.map((d, i) => <span key={d.day} className={`min-w-0 flex-1 ${i % 2 === days.length % 2 ? "invisible sm:visible" : ""}`}>{WEEKDAY.format(at(d.day))}<br />{Number(d.day.slice(8))}</span>)}
      </div>
    </figure>
  );
}

const SHORT = "#C2410C";

/** Milestone 68 -- what customers asked for and could not get: the share of the requested quantity that was unavailable. */
export function MostUnavailableChart({ rows, showMoney }: { rows: UnavailableProduct[]; showMoney: boolean }) {
  if (rows.length === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">Nothing was unavailable on the orders compared in this period.</p>;
  return (
    <ol className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[1.25rem_minmax(0,7.5rem)_minmax(0,1fr)] sm:grid-cols-[1.25rem_minmax(0,11rem)_minmax(0,1fr)] items-center gap-2 text-xs">
          <ProductPicture name={r.name} size={20} className="rounded-md" />
          <Link href={`/search?q=${encodeURIComponent(r.name)}`} className="truncate font-medium text-[#17251E] hover:underline" title={r.name}>{r.name}</Link>
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2">
              <span aria-hidden className="relative h-3 w-2/5 shrink-0 overflow-hidden rounded-r bg-[#F1E4DC]"><span className="absolute inset-y-0 left-0 rounded-r" style={{ width: `${Math.max(2, r.rate * 100)}%`, background: SHORT }} /></span>
              <span className="whitespace-nowrap font-semibold tabular-nums text-[#17251E]">{Math.round(r.rate * 100)}% not available</span>
              {r.change !== null && r.change !== 0 ? <span className={`whitespace-nowrap font-semibold ${r.change > 0 ? "text-red-800" : "text-emerald-800"}`}>{r.change > 0 ? "▲" : "▼"} {Math.abs(r.change)} pts</span> : null}
            </span>
            <span className="block truncate text-[#5E6B63]">
              {r.unavailable.toLocaleString("en-US")} of {r.requested.toLocaleString("en-US")} {r.unit} · {r.ordersShort} of {r.ordersCompared} order{r.ordersCompared === 1 ? "" : "s"} · {r.customersShort} customer{r.customersShort === 1 ? "" : "s"}
              {showMoney && r.lostValue > 0 ? ` · lost ${formatCurrencyAmount(r.currency, r.lostValue)}${r.lostMargin !== null ? ` (margin ${formatCurrencyAmount(r.currency, r.lostMargin)})` : ""}` : ""}
              {r.enough ? "" : " · few orders"}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export type DemandRow = { key: string; name: string; unit: string; quantity: number; value: number };

/** Milestone 67 -- the products ordered most, by value: what must be in stock. */
export function TopProductsChart({ rows, showMoney }: { rows: DemandRow[]; showMoney: boolean }) {
  if (rows.length === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">No orders in this period.</p>;
  const size = (r: DemandRow) => r.value;
  const max = Math.max(...rows.map(size));
  return (
    <ol className="space-y-1">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[1.25rem_minmax(0,7.5rem)_minmax(0,1fr)] sm:grid-cols-[1.25rem_minmax(0,11rem)_minmax(0,1fr)] items-center gap-2 text-xs">
          <ProductPicture name={r.name} size={20} className="rounded-md" />
          <Link href={`/search?q=${encodeURIComponent(r.name)}`} className="truncate font-medium text-[#17251E] hover:underline" title={r.name}>{r.name}</Link>
          <span className="flex flex-wrap items-center gap-x-2">
            <span aria-hidden className="h-3 rounded-r" style={{ width: `${(size(r) / max) * 55}%`, minWidth: 2, background: BAR }} />
            <span className="whitespace-nowrap tabular-nums text-[#17251E]">
              {showMoney ? <span className="font-semibold">{formatCurrencyAmount("USD", r.value)} </span> : null}
              <span className="text-[#5E6B63]">{r.quantity.toLocaleString("en-US")} {r.unit}</span>
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}
