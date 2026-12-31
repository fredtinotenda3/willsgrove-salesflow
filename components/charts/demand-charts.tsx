import type { UnavailableProduct } from "@/lib/reporting/supply-shortfall-core";
import Link from "next/link";
import { formatCurrencyAmount } from "@/lib/format/currency";

const BAR = "#1F7A4D";

const SHORT = "#C2410C";

/** Milestone 68 -- what customers asked for and could not get: the share of the requested quantity that was unavailable. */
export function MostUnavailableChart({ rows, showMoney }: { rows: UnavailableProduct[]; showMoney: boolean }) {
  if (rows.length === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">Nothing was unavailable on the orders compared in this period.</p>;
  return (
    <ol className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] items-center gap-2 text-xs">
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
        <li key={r.key} className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] items-center gap-2 text-xs">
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
