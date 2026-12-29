import Link from "next/link";
import { formatCurrencyAmount } from "@/lib/format/currency";
import type { CustomerValue, splitTrips } from "@/lib/director/graphs-core";

const link = "truncate font-medium text-[#17251E] hover:underline";
const None = ({ children }: { children: string }) => <p className="py-10 text-center text-sm text-[#5E6B63]">{children}</p>;

/** Milestone 74 -- where every open order is at this moment. */
export function PipelineChart({ steps }: { steps: { name: string; count: number; href: string }[] }) {
  const max = Math.max(...steps.map((s) => s.count), 0);
  if (max === 0) return <None>No open orders.</None>;
  return (
    <ol className="space-y-2.5">
      {steps.map((s) => (
        <li key={s.name} className="grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-2 text-xs">
          <Link href={s.href} className={link}>{s.name}</Link>
          <span className="flex items-center gap-2">
            <span aria-hidden className="h-5 rounded-r" style={{ width: `${(s.count / max) * 80}%`, minWidth: s.count > 0 ? 3 : 0, background: "#2F6DA8" }} />
            <span className="text-sm font-bold tabular-nums text-[#17251E]">{s.count}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function TopCustomersChart({ rows }: { rows: CustomerValue[] }) {
  if (rows.length === 0) return <None>No priced orders in this period.</None>;
  const max = Math.max(...rows.map((r) => r.value));
  return (
    <ol className="space-y-1.5">
      {rows.map((r) => (
        <li key={r.id} className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)] items-center gap-2 text-xs">
          <Link href={`/customers/${r.id}`} title={r.name} className={link}>{r.name}</Link>
          <span className="flex flex-wrap items-center gap-x-2">
            <span aria-hidden className="h-3.5 rounded-r" style={{ width: `${(r.value / max) * 50}%`, minWidth: 2, background: "#2F6DA8" }} />
            <span className="tabular-nums text-[#17251E]"><span className="font-semibold">{formatCurrencyAmount("USD", r.value)}</span> <span className="text-[#5E6B63]">{r.orders} order{r.orders === 1 ? "" : "s"}{r.unpriced > 0 ? `, ${r.unpriced} line${r.unpriced === 1 ? "" : "s"} not priced` : ""}</span></span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Bars left of the line lost money, right of it earned. The sign is written too, so colour is never alone. */
export function TripResultsChart({ trips }: { trips: ReturnType<typeof splitTrips> }) {
  const { known, hidden, unknown } = trips;
  const notes = [unknown > 0 ? `${unknown} trip${unknown === 1 ? "" : "s"} not shown: a cost or a price is still missing` : "", hidden > 0 ? `${hidden} better trip${hidden === 1 ? "" : "s"} not shown` : ""].filter(Boolean).join(". ");
  if (known.length === 0) return <None>{unknown > 0 ? `${unknown} trip${unknown === 1 ? "" : "s"} left, but a cost or a price is still missing.` : "No trips left in this period."}</None>;
  const low = Math.min(0, ...known.map((t) => t.amount));
  const span = Math.max(0, ...known.map((t) => t.amount)) - low || 1;
  const zero = (-low / span) * 100;
  return (
    <figure>
      <ol className="space-y-1.5">
        {known.map((t) => (
          <li key={t.id} className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_5rem] sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_5.5rem] items-center gap-2 text-xs">
            <Link href={`/trips/${t.id}`} title={`${t.reference}, ${t.route}`} className={link}>{t.route}</Link>
            <span aria-hidden className="relative h-3.5">
              <span className="absolute inset-y-[-3px] w-px bg-[#9BA89F]" style={{ left: `${zero}%` }} />
              <span className={`absolute inset-y-0 ${t.amount < 0 ? "rounded-l" : "rounded-r"}`} style={{ left: `${t.amount < 0 ? zero + (t.amount / span) * 100 : zero}%`, width: `${Math.max(0.6, (Math.abs(t.amount) / span) * 100)}%`, background: t.amount < 0 ? "#B3261E" : "#1F7A4D" }} />
            </span>
            <span className={`text-right font-semibold tabular-nums ${t.amount < 0 ? "text-[#8C1D18]" : "text-[#17251E]"}`}>{t.amount < 0 ? "-" : "+"}{formatCurrencyAmount("USD", Math.abs(t.amount))}</span>
          </li>
        ))}
      </ol>
      {notes ? <figcaption className="mt-2 text-xs text-[#5E6B63]">{notes}.</figcaption> : null}
    </figure>
  );
}
