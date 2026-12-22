import { Fragment } from "react";
import { BASIS_LABEL, type DirectorBrief } from "@/lib/director/brief";
import type { Insight } from "@/lib/director/analysis";

/**
 * Milestone 44 -- the Director's brief as one A4 page: the brief, the money ladder, Needs you, Money and up to three
 * insights, in compact tables. Bases are written out (print has no hover, no colour guarantee). No links are needed on
 * paper; record references are printed instead.
 */
const usd = (v: string | number | null) => (v === null ? "—" : `USD ${Number(v).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const SEV = { urgent: "Urgent", watch: "Watch", info: "For info" } as const;

const th = "border-b border-stone-400 py-1 pr-2 text-left text-[10px] font-semibold uppercase tracking-wide text-stone-700";
const td = "border-b border-stone-200 py-1 pr-2 align-top text-[11px] text-stone-900";
const h2 = "mt-4 text-[12px] font-bold uppercase tracking-wider text-[#17251E]";

export function PrintBrief({ brief, insights, periodLabel, comparisonLabel, generatedAt }: { brief: DirectorBrief; insights: Insight[]; periodLabel: string; comparisonLabel: string; generatedAt: string }) {
  const printed = new Date(generatedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare", dateStyle: "medium", timeStyle: "short" });
  return (
    <article className="mx-auto max-w-[190mm] text-stone-900">
      <header className="flex items-end justify-between gap-4 border-b-2 border-[#17251E] pb-2">
        <div>
          <p className="text-[10px] uppercase tracking-widest text-stone-600">Willsgrove SalesFlow · Director&apos;s brief</p>
          <h1 className="text-[18px] font-bold text-[#17251E]">{periodLabel}</h1>
          <p className="text-[11px] text-stone-700">Compared with {comparisonLabel}. Figures as at {printed} (Harare). Demo data excluded.</p>
        </div>
        <p className="text-right text-[11px] text-stone-700">
          Cost data complete: <strong>{brief.completeness.percent === null ? "no trips" : `${brief.completeness.percent}%`}</strong>
          {brief.completeness.tasks.length ? <span className="block">{brief.completeness.tasks.length} gap(s) to close</span> : null}
        </p>
      </header>

      <h2 className={h2}>The brief</h2>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11.5px] leading-snug">
        {brief.sentences.map((s, i) => <li key={i}>{s.text}</li>)}
      </ul>

      <h2 className={h2}>Money ladder (separate values, never added)</h2>
      <table className="mt-1 w-full border-collapse">
        <thead><tr>{["Step", "Value", "Basis", "Records"].map((c) => <th key={c} scope="col" className={th}>{c}</th>)}</tr></thead>
        <tbody>
          {brief.ladder.map((s) => (
            <tr key={s.key}>
              <th scope="row" className={`${td} text-left font-semibold`}>{s.label}</th>
              <td className={`${td} tabular-nums`}>{s.value === null ? "Not tracked" : usd(s.value)}</td>
              <td className={td}>{BASIS_LABEL[s.basis]}</td>
              <td className={`${td} tabular-nums`}>{s.count ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 className={h2}>Needs you (live at {printed.split(", ").at(-1)})</h2>
      {brief.needsYou.length === 0 ? (
        <p className="mt-1 text-[11px]">Nothing needs your decision right now.</p>
      ) : (
        <table className="mt-1 w-full border-collapse">
          <thead><tr>{["", "What", "Record", "Impact", "Basis"].map((c, i) => <th key={i} scope="col" className={th}>{c}</th>)}</tr></thead>
          <tbody>
            {brief.needsYou.slice(0, 7).map((r, i) => (
              <tr key={i}>
                <td className={`${td} font-semibold`}>{SEV[r.severity]}</td>
                <td className={td}>{r.title}</td>
                <td className={td}>{r.record}{r.ageDays !== null ? ` · ${r.ageDays} d` : ""}</td>
                <td className={`${td} whitespace-nowrap tabular-nums`}>{usd(r.impactUsd)}</td>
                <td className={td}>{r.impactUsd === null ? "—" : BASIS_LABEL[r.impactBasis]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2 className={h2}>Money (USD only; other currencies are counted, never added)</h2>
      <table className="mt-1 w-full border-collapse">
        <tbody>
          {Array.from({ length: Math.ceil(brief.money.length / 2) }, (_, r) => [brief.money[r], brief.money[r + Math.ceil(brief.money.length / 2)]]).map((pair, r) => (
            <tr key={r}>
              {pair.map((f, c) =>
                f ? (
                  <Fragment key={f.key}>
                    <th scope="row" className={`${td} text-left font-normal ${c === 1 ? "pl-4" : ""}`}>{f.label}</th>
                    <td className={`${td} whitespace-nowrap text-right tabular-nums font-semibold`}>{f.value === null ? (f.basis === "MISSING" ? "Not computed" : "Not tracked") : usd(f.value)} <span className="font-normal text-stone-700">· {BASIS_LABEL[f.basis]}</span></td>
                  </Fragment>
                ) : (
                  <td key={`empty-${c}`} colSpan={2} className={td} />
                )
              )}
            </tr>
          ))}
        </tbody>
      </table>

      {insights.length ? (
        <>
          <h2 className={h2}>Insights (rule-based, last 28 days)</h2>
          <ol className="mt-1 space-y-1 text-[11px] leading-snug">
            {insights.slice(0, 3).map((x, i) => (
              <li key={i}>
                <strong>{x.title}.</strong> {x.finding} {x.impactUsd !== null ? <span className="tabular-nums">({usd(x.impactUsd)}, {BASIS_LABEL[x.impactBasis]})</span> : null} <span className="text-stone-700">Consider: {x.consider}</span>
              </li>
            ))}
          </ol>
        </>
      ) : null}

      <footer className="mt-4 border-t border-stone-300 pt-1 text-[9.5px] leading-snug text-stone-700">
        Bases: Actual = recorded · Settled = trip costs final · Provisional = not settled, the cash advance stands in for cost · Estimated = some lines unpriced or distance routed · Pending = awaiting a decision, not a loss · Missing = an input is not recorded · Unavailable = not tracked.
        Contribution = selling value − buying cost − trip cash cost; overheads are not deducted. An order is not revenue until invoiced. SalesFlow records no order-approval step.
      </footer>
    </article>
  );
}
