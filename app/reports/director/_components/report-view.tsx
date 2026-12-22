import type { ReactNode } from "react";
import Link from "next/link";
import { AlertOctagon, AlertTriangle, ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import { DataCompletenessBadge } from "@/components/kpi/data-completeness-badge";
import { CollapsibleCard, PagedTable } from "@/app/components/excel-table";
import type { DirectorReport, DItem, DKpi, DSection } from "@/lib/director/types";
import { DirectorChart } from "./director-chart";
import { DirectorBriefView } from "./director-brief";
import { StateBlock } from "@/components/system/state-block";
import { ControlBar } from "@/components/briefing/sections";
import { periodTabs } from "@/lib/director/period-tabs";

const card = "overflow-hidden rounded-xl border border-[#E8EBE6] bg-white";

const ITEM_STYLE: Record<DItem["severity"], { cls: string; icon: typeof Info; label: string }> = {
  critical: { cls: "border-red-200 bg-red-50 text-red-900", icon: AlertOctagon, label: "Critical" },
  high: { cls: "border-orange-200 bg-orange-50 text-orange-900", icon: AlertTriangle, label: "High" },
  attention: { cls: "border-amber-200 bg-amber-50 text-amber-900", icon: AlertTriangle, label: "Attention" },
  info: { cls: "border-gray-200 bg-gray-50 text-gray-700", icon: Info, label: "Info" },
};

function Item({ item }: { item: DItem }) {
  const s = ITEM_STYLE[item.severity];
  const Icon = s.icon;
  return (
    <li className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${s.cls}`}>
      <Icon size={14} className="mt-0.5 shrink-0" aria-hidden />
      <span>
        <span className="sr-only">{s.label}: </span>
        {item.href ? <Link href={item.href} className="underline-offset-2 hover:underline">{item.text}</Link> : item.text}
      </span>
    </li>
  );
}

const TONE: Record<NonNullable<DKpi["tone"]>, string> = { "money-in": "border-l-4 border-l-[#2E8B57]", "money-out": "border-l-4 border-l-[#E45756]", neutral: "" };

function Kpi({ k, priorLabel }: { k: DKpi; priorLabel: string }) {
  const good = k.change === null || k.polarity === "neutral" ? null : (k.polarity === "up-good") === k.change > 0;
  const Arrow = k.change !== null && k.change < 0 ? ArrowDownRight : ArrowUpRight;
  return (
    <div className={`rounded-lg border border-gray-100 bg-white p-3 ${k.tone ? TONE[k.tone] : ""}`}>
      <p className="text-[11px] text-gray-500">{k.label}</p>
      <p className="mt-1 text-lg font-bold tabular-nums text-[#17251E]">{k.value}</p>
      {k.previous !== null ? (
        <p className="mt-0.5 flex items-center gap-1 text-[11px] text-gray-500" title={`Comparison: ${priorLabel}`}>
          {k.change !== null && k.change !== 0 ? <Arrow size={12} className={good === null ? "text-gray-500" : good ? "text-emerald-600" : "text-red-600"} aria-hidden /> : null}
          <span>{priorLabel.split(",")[0]}: {k.previous}{k.change !== null ? ` (${k.change > 0 ? "+" : ""}${k.change}%)` : ""}</span>
        </p>
      ) : null}
      <p className="mt-1 text-[10px] leading-snug text-gray-500">{k.basis}</p>
    </div>
  );
}

function Section({ s, priorLabel }: { s: DSection; priorLabel: string }) {
  return (
    <CollapsibleCard
      id={s.id}
      title={s.title}
      subtitle={s.howToRead}
      actions={s.completeness ? <DataCompletenessBadge subject={s.completeness.subject} total={s.completeness.total} parts={s.completeness.parts} /> : undefined}
    >
      {s.kpis?.length ? <div className="grid gap-3 px-5 pb-4 sm:grid-cols-2 lg:grid-cols-4">{s.kpis.map((k) => <Kpi key={k.label} k={k} priorLabel={priorLabel} />)}</div> : null}
      {s.charts?.length ? (
        <div className={`grid gap-5 px-5 pb-4 ${s.charts.length > 1 ? "xl:grid-cols-2" : ""}`}>
          {s.charts.map((c) => (
            <figure key={c.title} className="rounded-lg border border-gray-100 p-3">
              <figcaption>
                <p className="text-xs font-semibold text-[#17251E]">{c.title}</p>
                <p className="mb-2 text-[11px] text-gray-500">How to read this: {c.howToRead}</p>
              </figcaption>
              <DirectorChart chart={c} />
            </figure>
          ))}
        </div>
      ) : null}
      {s.table ? <div className="px-5 pb-4"><PagedTable columns={s.table.columns} rows={s.table.rows} emptyText={s.table.emptyText} note={s.table.note} numbered={s.table.numbered ?? true} rowHrefs={s.table.rowHrefs} leftAlignFirst={s.id === "by-day"} /></div> : null}
      {s.notes?.length ? <ul className="list-disc space-y-0.5 px-9 pb-3 text-[11px] text-gray-600">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
      {s.links?.length ? <div className="flex gap-3 px-5 pb-4 text-xs" data-print-hide>{s.links.map((l) => <Link key={l.href} href={l.href} className="font-semibold text-[#1F7A4D] hover:underline">{l.label} →</Link>)}</div> : null}
    </CollapsibleCard>
  );
}

/**
 * `evidence` (Milestone 44) is the streamed evidence sections -- Flow, Supply, Trips, Customers, Insights,
 * Methodology -- passed in by the page inside a Suspense boundary so the brief shows first.
 */
export function DirectorReportView({ report, evidence }: { report: DirectorReport; evidence?: ReactNode }) {
  if (report.future) {
    return <StateBlock kind="empty" title="This period has not started yet" cause={report.notes[0] ?? "Nothing has happened to report."} fix={{ label: "Open today", href: "/reports/director" }} />;
  }
  return (
    <div className="space-y-5">
      {report.brief ? (
        <ControlBar
          periodLabel={report.currentLabel}
          comparisonLabel={report.priorLabel}
          generatedAt={report.generatedAt}
          periods={periodTabs(report.view, report.date, new Date(report.generatedAt))}
          completeness={{ percent: report.brief.completeness.percent, gaps: report.brief.completeness.tasks.length }}
          exportHref={`/api/reports/director/${report.view}/export?week=${report.date}`}
          printHref={`/reports/director/${report.view}/brief?week=${report.date}`}
        />
      ) : null}
      {report.brief ? <DirectorBriefView brief={report.brief} title={report.currentLabel} /> : null}
      {evidence}
      {report.brief ? (
        // Milestone 44: the previous full report, collapsed. Every figure in it is also in the Excel export.
        <details id="detail" className="group/detail scroll-mt-28 border-t border-stone-300 pt-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] [&::-webkit-details-marker]:hidden">
            <span>
              <span className="block text-base font-bold text-[#17251E]">Full detail</span>
              <span className="block text-xs text-stone-600">The complete period report as before: every table behind the brief, including the day-by-day tables. Also in the Excel export.</span>
            </span>
            <span className="text-xs font-semibold text-stone-600 group-open/detail:hidden">Show</span>
            <span className="hidden text-xs font-semibold text-stone-600 group-open/detail:inline">Hide</span>
          </summary>
          <div className="mt-5 space-y-5">{fullDetail(report)}</div>
        </details>
      ) : (
        fullDetail(report)
      )}
    </div>
  );
}

function fullDetail(report: DirectorReport) {
  return (
    <>
      <section className={`${card} p-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] uppercase tracking-wider text-gray-500">{report.title}</p>
            <h2 className="text-lg font-bold text-[#17251E]">{report.currentLabel}</h2>
            <p className="text-xs text-gray-500">Compared with {report.priorLabel}. Generated {new Date(report.generatedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" })} (Harare).</p>
          </div>
          <DataCompletenessBadge subject={report.completeness.subject} total={report.completeness.total} parts={report.completeness.parts} />
        </div>
        {report.brief ? (
          <div className="mt-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#17251E]">What changed</h3>
            {report.changes.length === 0 ? <p className="mt-2 text-xs text-gray-500">No change against {report.priorLabel}.</p> : <ul className="mt-2 grid gap-1.5 lg:grid-cols-2">{report.changes.map((c, i) => <Item key={i} item={c} />)}</ul>}
          </div>
        ) : (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{report.headline.map((k) => <Kpi key={k.label} k={k} priorLabel={report.priorLabel} />)}</div>
            <div className="mt-4 grid gap-4 lg:grid-cols-2">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#17251E]">Needs attention</h3>
                {report.attention.length === 0 ? <p className="mt-2 text-xs text-gray-500">Nothing from this period needs attention.</p> : <ul className="mt-2 space-y-1.5">{report.attention.map((d, i) => <Item key={i} item={d} />)}</ul>}
              </div>
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#17251E]">What changed</h3>
                {report.changes.length === 0 ? <p className="mt-2 text-xs text-gray-500">No change against {report.priorLabel}.</p> : <ul className="mt-2 space-y-1.5">{report.changes.map((c, i) => <Item key={i} item={c} />)}</ul>}
              </div>
            </div>
          </>
        )}
      </section>
      {report.sections.map((s) => <Section key={s.id} s={s} priorLabel={report.priorLabel} />)}
      <section className={`${card} p-4`}>
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#17251E]">How to read these figures</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[11px] text-gray-500">{report.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </section>
    </>
  );
}
