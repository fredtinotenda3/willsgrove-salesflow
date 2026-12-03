import Link from "next/link";
import { AlertOctagon, AlertTriangle, ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import { DataCompletenessBadge } from "@/components/kpi/data-completeness-badge";
import type { DirectorReport, DItem, DKpi, DSection } from "@/lib/director/types";
import { FlowChart } from "./flow-chart";
import { PagedTable } from "./paged-table";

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

function Kpi({ k }: { k: DKpi }) {
  const good = k.change === null || k.polarity === "neutral" ? null : (k.polarity === "up-good") === k.change > 0;
  const Arrow = k.change !== null && k.change < 0 ? ArrowDownRight : ArrowUpRight;
  return (
    <div className="rounded-lg border border-gray-100 p-3">
      <p className="text-[11px] text-gray-500">{k.label}</p>
      <p className="mt-1 text-lg font-bold tabular-nums text-[#17251E]">{k.value}</p>
      {k.previous !== null ? (
        <p className="mt-0.5 flex items-center gap-1 text-[11px] text-gray-500">
          {k.change !== null && k.change !== 0 ? <Arrow size={12} className={good === null ? "text-gray-400" : good ? "text-emerald-600" : "text-red-600"} aria-hidden /> : null}
          <span>was {k.previous}{k.change !== null ? ` (${k.change > 0 ? "+" : ""}${k.change}%)` : ""}</span>
        </p>
      ) : null}
      <p className="mt-1 text-[10px] leading-snug text-gray-400">{k.basis}</p>
    </div>
  );
}

function Section({ s }: { s: DSection }) {
  return (
    <section className={card}>
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
        <div className="max-w-3xl">
          <h3 className="text-sm font-bold text-[#17251E]">{s.title}</h3>
          <p className="mt-0.5 text-[11px] text-gray-500">{s.howToRead}</p>
        </div>
        {s.completeness ? <DataCompletenessBadge subject={s.completeness.subject} total={s.completeness.total} parts={s.completeness.parts} /> : null}
      </div>
      {s.kpis?.length ? <div className="grid gap-3 px-4 pb-4 sm:grid-cols-2 lg:grid-cols-4">{s.kpis.map((k) => <Kpi key={k.label} k={k} />)}</div> : null}
      {s.chart ? (
        <div className="px-4 pb-4">
          <p className="text-xs font-semibold text-[#17251E]">{s.chart.title}</p>
          <p className="text-[11px] text-gray-500">{s.chart.howToRead}</p>
          <FlowChart chart={s.chart} />
        </div>
      ) : null}
      {s.table ? <PagedTable columns={s.table.columns} rows={s.table.rows} emptyText={s.table.emptyText} note={s.table.note} /> : null}
      {s.notes?.length ? <ul className="px-4 pb-3 text-[11px] text-gray-500">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
    </section>
  );
}

export function DirectorReportView({ report }: { report: DirectorReport }) {
  return (
    <div className="space-y-5">
      <section className={`${card} p-4`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] uppercase tracking-wider text-gray-400">{report.title}</p>
            <h2 className="text-lg font-bold text-[#17251E]">{report.currentLabel}</h2>
            <p className="text-xs text-gray-500">Compared with {report.priorLabel}. Generated {new Date(report.generatedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" })} (Harare).</p>
          </div>
          <DataCompletenessBadge subject={report.completeness.subject} total={report.completeness.total} parts={report.completeness.parts} />
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#17251E]">What needs a decision</h3>
            {report.decisions.length === 0 ? <p className="mt-2 text-xs text-gray-500">Nothing needs a decision right now.</p> : <ul className="mt-2 space-y-1.5">{report.decisions.map((d, i) => <Item key={i} item={d} />)}</ul>}
          </div>
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#17251E]">What changed</h3>
            {report.changes.length === 0 ? <p className="mt-2 text-xs text-gray-500">No change against {report.priorLabel}.</p> : <ul className="mt-2 space-y-1.5">{report.changes.map((c, i) => <Item key={i} item={c} />)}</ul>}
          </div>
        </div>
      </section>
      {report.sections.map((s) => <Section key={s.id} s={s} />)}
      <section className={`${card} p-4`}>
        <h3 className="text-xs font-bold uppercase tracking-wider text-[#17251E]">How to read these figures</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[11px] text-gray-500">{report.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      </section>
    </div>
  );
}
