import Link from "next/link";
import { formatCurrencyAmount } from "@/lib/format/currency";
import type { splitTrips } from "@/lib/director/graphs-core";

const link = "truncate font-medium text-[#17251E] hover:underline";
const None = ({ children }: { children: string }) => <p className="py-10 text-center text-sm text-[#5E6B63]">{children}</p>;

export type RankedRow = { key: string; name: string; href: string | null; value: number; detail: string };

/** Milestone 92 -- a ranking in money: the name opens the records, the bar compares, the line under it explains. */
export function RankedBars({ rows, colour, empty }: { rows: RankedRow[]; colour: string; empty: string }) {
  if (rows.length === 0) return <None>{empty}</None>;
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ol className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.key} className="text-xs text-[#17251E]">
          <p className="flex items-baseline justify-between gap-3">
            {r.href ? <Link href={r.href} title={r.name} className={`min-w-0 ${link}`}>{r.name}</Link> : <span title={r.name} className="min-w-0 truncate font-medium">{r.name}</span>}
            <span className="shrink-0 font-bold tabular-nums">{formatCurrencyAmount("USD", r.value)}</span>
          </p>
          <span aria-hidden className="mt-1 block h-1.5 rounded-full bg-[#F1F4F1]"><span className="block h-full rounded-full" style={{ width: `${Math.max(0.5, (r.value / max) * 100)}%`, background: colour }} /></span>
          <p className="mt-0.5 text-[11px] text-[#5E6B63]">{r.detail}</p>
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
