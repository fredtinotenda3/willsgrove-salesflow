/**
 * Milestone 89 -- how one amount becomes another, one line per step. Used for order -> invoice and sales -> contribution,
 * so both read the same way. Server-rendered; every figure is written out and the sign never depends on colour alone.
 */
export type BarStep = { key: string; label: string; /** Signed for a change; the full value for a total. */ amount: number; kind: "total" | "change" | "result"; tone?: "sales" | "invoice" | "loss" | "cost" | "gain"; hint?: string };

const TONE = { sales: "#173D2E", invoice: "#2563EB", loss: "#B42318", cost: "#B7791F", gain: "#1F7A4D" } as const;

export function StepBars({ steps, money, label }: { steps: BarStep[]; money: (v: number) => string; label: string }) {
  // Where each bar starts: a total starts at zero, a change starts where the bar before it ended.
  const bars = steps.reduce<{ s: BarStep; from: number; to: number }[]>((done, s) => {
    const from = s.kind === "change" ? (done.at(-1)?.to ?? 0) : 0;
    return [...done, { s, from, to: from + s.amount }];
  }, []);
  const hi = Math.max(0, ...bars.flatMap((b) => [b.from, b.to]));
  const lo = Math.min(0, ...bars.flatMap((b) => [b.from, b.to]));
  const span = hi - lo || 1;
  const pct = (v: number) => ((v - lo) / span) * 100;
  return (
    <ol aria-label={label} className="space-y-1.5">
      {bars.map(({ s, from, to }) => {
        const strong = s.kind !== "change";
        const colour = s.kind === "result" ? (s.amount < 0 ? TONE.loss : TONE[s.tone ?? "gain"]) : TONE[s.tone ?? (s.amount < 0 ? "loss" : "gain")];
        return (
          <li key={s.key} className={`grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[148px_1fr_104px] ${strong ? "py-1" : ""} ${s.kind === "result" ? "border-t border-[#E3E8E3] pt-2.5" : ""}`}>
            <span className={`text-xs text-[#17251E] ${strong ? "font-bold" : ""}`}>
              {s.label}
              {s.hint ? <span className="block text-[10px] font-normal text-[#5E6B63]">{s.hint}</span> : null}
            </span>
            <span className="relative order-last col-span-2 h-4 rounded bg-[#F1F4F1] sm:order-none sm:col-span-1" aria-hidden>
              <span className="absolute inset-y-0 rounded" style={{ left: `${pct(Math.min(from, to))}%`, width: `${Math.max(0.5, (Math.abs(to - from) / span) * 100)}%`, background: colour }} />
            </span>
            <span className={`text-right tabular-nums text-[#17251E] ${strong ? "text-sm font-extrabold" : "text-xs font-semibold"}`}>{s.kind === "change" && s.amount > 0 ? "+" : ""}{money(s.amount)}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** One row of headline figures: the same cell everywhere, so nothing shouts louder than the number. */
export function Figures({ items }: { items: { label: string; value: string; hint?: string; tone?: "bad" | "good" }[] }) {
  return (
    <dl className="grid grid-cols-2 overflow-hidden rounded-xl border border-[#E3E8E3] bg-white *:shadow-[0_0_0_0.5px_#E3E8E3] sm:grid-cols-3 xl:auto-cols-fr xl:grid-flow-col xl:grid-cols-none">
      {items.map((i) => (
        <div key={i.label} className="flex flex-col bg-white px-4 py-3">
          <dt className="text-[11px] font-medium text-[#5E6B63]">{i.label}</dt>
          <dd className={`mt-0.5 text-xl font-bold tabular-nums ${i.tone === "bad" ? "text-red-800" : i.tone === "good" ? "text-[#1F7A4D]" : "text-[#17251E]"}`}>{i.value}</dd>
          {i.hint ? <dd className="mt-0.5 text-[11px] text-[#5E6B63]">{i.hint}</dd> : null}
        </div>
      ))}
    </dl>
  );
}
