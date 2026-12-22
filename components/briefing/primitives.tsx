import Link from "next/link";
import { AlertOctagon, AlertTriangle, ArrowRight, CircleCheck, CircleDashed, CircleHelp, Clock, FileQuestion, Gauge, Info, ShieldCheck } from "lucide-react";
import type { ComponentType } from "react";
import { BASIS_LABEL, type Basis, type Completeness, type LadderStep, type MoneyFigure, type NeedsYouRow } from "@/lib/director/brief";

/**
 * Milestone 41 -- briefing primitives. Server components, no client state.
 * Every figure carries its basis in TEXT and an ICON (never colour alone); a value that cannot be known renders the
 * basis word, never a zero. Numbers use tabular figures so columns line up.
 */

type IconT = ComponentType<{ className?: string; "aria-hidden"?: boolean }>;

const BASIS_STYLE: Record<Basis, { cls: string; icon: IconT }> = {
  ACTUAL: { cls: "border-emerald-200 bg-emerald-50 text-emerald-900", icon: CircleCheck },
  SETTLED: { cls: "border-emerald-200 bg-emerald-50 text-emerald-900", icon: ShieldCheck },
  PROVISIONAL: { cls: "border-amber-300 bg-amber-50 text-amber-900", icon: Clock },
  ESTIMATED: { cls: "border-amber-300 bg-amber-50 text-amber-900", icon: Gauge },
  PENDING: { cls: "border-sky-200 bg-sky-50 text-sky-900", icon: CircleDashed },
  MISSING: { cls: "border-red-200 bg-red-50 text-red-900", icon: FileQuestion },
  UNAVAILABLE: { cls: "border-stone-300 bg-stone-100 text-stone-700", icon: CircleHelp },
};

export function BasisChip({ basis }: { basis: Basis }) {
  const s = BASIS_STYLE[basis];
  const Icon = s.icon;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-4 ${s.cls}`}>
      <Icon className="h-3 w-3" aria-hidden />
      {BASIS_LABEL[basis]}
    </span>
  );
}

export function formatUsd(v: string | null): string | null {
  if (v === null) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return `USD ${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** One value with its basis. `value` null renders the basis word ("Unavailable", "Missing"), never 0. */
export function Figure({ value, basis, size = "md" }: { value: string | null; basis: Basis; size?: "md" | "lg" }) {
  const text = formatUsd(value);
  const cls = size === "lg" ? "text-xl sm:text-2xl" : "text-base";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {text === null ? <span className={`${cls} font-semibold text-stone-500`}>{basis === "MISSING" ? "Not computed" : "Not tracked"}</span> : <span className={`${cls} font-bold tabular-nums text-stone-900`}>{text}</span>}
      <BasisChip basis={basis} />
    </div>
  );
}

function MaybeLink({ href, className, children }: { href: string | null; className?: string; children: React.ReactNode }) {
  if (!href) return <div className={`${className ?? ""} rounded-xl`}>{children}</div>;
  return (
    <Link href={href} className={`${className ?? ""} block rounded-xl outline-none transition hover:border-[#1F5135]/40 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-[#1F5135]`}>
      {children}
    </Link>
  );
}

/** Ordered → Approved → Delivered → Invoiced → Collected. Separate values, never added together. */
export function MoneyLadder({ steps }: { steps: LadderStep[] }) {
  return (
    <section id="b-ladder" aria-labelledby="ladder-h" className="scroll-mt-28">
      <h3 id="ladder-h" className="text-xs font-bold uppercase tracking-wider text-stone-600">Money ladder</h3>
      <p className="mt-0.5 text-xs text-stone-500">Each step is a separate value. An order is not revenue until it is invoiced.</p>
      <ol className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {steps.map((s, i) => (
          <li key={s.key} className="relative">
            <MaybeLink href={s.href} className="h-full min-h-[44px] border border-stone-200 bg-white p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-stone-600">
                  <span className="mr-1 text-stone-400">{i + 1}.</span>
                  {s.label}
                </span>
                {s.count !== null ? <span className="text-[11px] tabular-nums text-stone-500">{s.count.toLocaleString("en-GB")}</span> : null}
              </div>
              <div className="mt-1.5">
                <Figure value={s.value} basis={s.basis} />
              </div>
              <p className="mt-1.5 text-[11px] leading-4 text-stone-500">{s.note}</p>
            </MaybeLink>
          </li>
        ))}
      </ol>
    </section>
  );
}

const SEVERITY: Record<NeedsYouRow["severity"], { label: string; icon: IconT; cls: string }> = {
  urgent: { label: "Urgent", icon: AlertOctagon, cls: "text-red-700" },
  watch: { label: "Watch", icon: AlertTriangle, cls: "text-amber-700" },
  info: { label: "For info", icon: Info, cls: "text-stone-500" },
};

export function AttentionRow({ row }: { row: NeedsYouRow }) {
  const s = SEVERITY[row.severity];
  const Icon = s.icon;
  const impact = formatUsd(row.impactUsd);
  return (
    <li>
      <Link href={row.href} className="grid min-h-[44px] grid-cols-1 gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 outline-none hover:bg-stone-50 focus-visible:ring-2 focus-visible:ring-[#1F5135] sm:grid-cols-[auto_1fr_auto]">
        <span className={`mt-0.5 inline-flex items-center gap-1 text-[11px] font-bold uppercase sm:w-20 ${s.cls}`}>
          <Icon className="h-4 w-4" aria-hidden />
          <span>{s.label}</span>
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-stone-900">{row.title}</span>
          <span className="block break-words text-xs text-stone-500">
            {row.record}
            {row.ageDays === null ? "" : row.ageDays === 0 ? " · today" : ` · ${row.ageDays} day${row.ageDays === 1 ? "" : "s"} old`}
          </span>
        </span>
        <span className="flex flex-wrap items-center gap-2 sm:col-start-3 sm:justify-end">
          {impact ? <span className="text-sm font-bold tabular-nums text-stone-900">{impact}</span> : null}
          {impact ? <BasisChip basis={row.impactBasis} /> : null}
          <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-[#1F5135]">
            {row.action}
            <ArrowRight className="h-3 w-3" aria-hidden />
          </span>
        </span>
      </Link>
    </li>
  );
}

export function NeedsYouList({ rows, limit = 7 }: { rows: NeedsYouRow[]; limit?: number }) {
  const shown = rows.slice(0, limit);
  return (
    <section id="needs-you" aria-labelledby="needs-h" className="scroll-mt-28 rounded-xl border border-stone-200 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 id="needs-h" className="text-xs font-bold uppercase tracking-wider text-stone-600">Needs you</h3>
        <span className="text-xs text-stone-500">Live now · ranked by urgency, then money at risk</span>
      </div>
      {shown.length === 0 ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-stone-600">
          <CircleCheck className="h-4 w-4 text-emerald-700" aria-hidden />
          Nothing needs your decision right now.
        </p>
      ) : (
        <ol className="mt-2 divide-y divide-stone-100">{shown.map((r, i) => <AttentionRow key={`${r.kind}-${i}`} row={r} />)}</ol>
      )}
      {rows.length > limit ? <p className="mt-2 text-xs text-stone-600">{rows.length - limit} lower-priority item(s) not shown; they stay in their own queues.</p> : null}
    </section>
  );
}

export function CompletenessMeter({ c }: { c: Completeness }) {
  const pct = c.percent;
  return (
    <section id="completeness" aria-labelledby="comp-h" className="scroll-mt-28 rounded-xl border border-stone-200 bg-white p-4">
      <h3 id="comp-h" className="text-xs font-bold uppercase tracking-wider text-stone-600">How complete is this data?</h3>
      <div className="mt-2 flex items-center gap-3">
        <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-stone-200" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined} aria-label="Trips with a complete cost">
          {pct !== null ? <div className="h-full rounded-full bg-[#1F5135]" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} /> : null}
        </div>
        <span className="w-24 text-right text-sm font-bold tabular-nums text-stone-900">{pct === null ? "No trips" : `${pct.toFixed(0)}%`}</span>
      </div>
      <p className="mt-1.5 text-xs text-stone-600">{c.summary}</p>
      {c.tasks.length ? (
        <ul className="mt-2 space-y-1">
          {c.tasks.map((t) => (
            <li key={t.label}>
              <Link href={t.href} className="flex min-h-[44px] items-center justify-between gap-2 rounded-lg px-2 text-sm text-stone-800 hover:bg-stone-50 focus-visible:ring-2 focus-visible:ring-[#1F5135] sm:min-h-0 sm:py-1.5">
                <span>{t.label}</span>
                <span className="inline-flex items-center gap-1 font-semibold tabular-nums text-[#1F5135]">
                  {t.count.toLocaleString("en-GB")}
                  <ArrowRight className="h-3 w-3" aria-hidden />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function MoneyPanel({ figures }: { figures: MoneyFigure[] }) {
  const tone = { in: "border-l-[#1F5135]", out: "border-l-red-500", neutral: "border-l-stone-300" } as const;
  return (
    <section id="b-money" aria-labelledby="money-h" className="scroll-mt-28">
      <h3 id="money-h" className="text-xs font-bold uppercase tracking-wider text-stone-600">Money</h3>
      <p className="mt-0.5 text-xs text-stone-500">USD only. Other currencies are counted, never added. Pending is not a loss; a cash advance is not an expense.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
        {figures.map((f) => (
          <MaybeLink key={f.key} href={f.href} className={`h-full border border-l-4 border-stone-200 bg-white p-3 ${tone[f.tone]}`}>
            <span className="text-xs font-semibold text-stone-600">{f.label}</span>
            <div className="mt-1.5">
              <Figure value={f.value} basis={f.basis} />
            </div>
            <p className="mt-1.5 text-[11px] leading-4 text-stone-500">{f.note}</p>
          </MaybeLink>
        ))}
      </div>
    </section>
  );
}
