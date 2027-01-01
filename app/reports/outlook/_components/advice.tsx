import Link from "next/link";
import { ACTION_STATUS_LABELS, actionKey } from "@/lib/management-intelligence/action-state";
import type { TrackedAction } from "@/lib/management-intelligence/actions";
import { BASIS_KIND_LABELS, PRIORITY_LABELS, RESPONSIBLE_FUNCTION_LABELS, type FindingPriority, type ManagementFinding } from "@/lib/management-intelligence/types";
import { ActionControls } from "./action-controls";

/** Milestone 97 -- advice as a list: one line each, and the records, the sums and who deals with it one click away. */
const PRIORITY: Record<FindingPriority, string> = { CRITICAL: "bg-red-100 text-red-900", HIGH: "bg-orange-100 text-orange-900", MEDIUM: "bg-amber-100 text-amber-900", LOW: "bg-[#EEF2EE] text-[#3D4A42]" };
export type Assignee = { id: string; name: string; role: string };

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => <div><dt className="text-[11px] font-semibold text-[#5E6B63]">{label}</dt><dd className="mt-0.5">{children}</dd></div>;

/** "Repeat claims: Shop A", "Repeat claims: Shop B" and so on are one matter, so they are one line with the names inside. */
function grouped(findings: readonly ManagementFinding[]): { key: string; title: string; items: ManagementFinding[] }[] {
  const out = new Map<string, { key: string; title: string; items: ManagementFinding[] }>();
  for (const f of findings) {
    const at = f.title.indexOf(": ");
    const key = at > 0 ? `${f.reportId}|${f.title.slice(0, at)}` : `${f.reportId}:${f.key}`;
    const g = out.get(key) ?? { key, title: at > 0 ? f.title.slice(0, at) : f.title, items: [] };
    g.items.push(f);
    out.set(key, g);
  }
  return [...out.values()];
}

export function AdviceList({ findings, tracked, assignees }: { findings: readonly ManagementFinding[]; tracked: readonly TrackedAction[]; assignees: Assignee[] }) {
  const byKey = new Map(tracked.map((t) => [t.findingKey, t]));
  const one = (f: ManagementFinding, title = f.title, inside = false) => <Advice key={`${f.reportId}:${f.key}`} f={f} title={title} inside={inside} t={byKey.get(actionKey(f.reportId, f.key))} assignees={assignees} />;
  return (
    <ol className="divide-y divide-[#EEF1EE]">
      {grouped(findings).map((g) => (
        <li key={g.key}>
          {g.items.length === 1 ? one(g.items[0]!) : (
            <details className="group">
              <summary className={SUMMARY}>
                <Priority p={g.items[0]!.priority} />
                <span className="min-w-0 flex-1 basis-52"><span className="block text-sm font-semibold text-[#17251E]">{g.title}: {g.items.length}</span><span className="block text-xs text-[#5E6B63]">{g.items[0]!.recommendedAction}</span></span>
                <span className={OWNER}>Open to see each</span>
              </summary>
              <div className="mb-3 divide-y divide-[#EEF1EE] border-l-2 border-[#DDE5DE] pl-3">{g.items.map((f) => one(f, f.title.slice(f.title.indexOf(": ") + 2), true))}</div>
            </details>
          )}
        </li>
      ))}
    </ol>
  );
}

const SUMMARY = "flex cursor-pointer flex-wrap items-start gap-x-3 gap-y-1 py-2.5 hover:bg-[#F7FAF4]";
const OWNER = "text-[11px] text-[#5E6B63] max-sm:basis-full max-sm:pl-[4.75rem] sm:text-right";
const Priority = ({ p }: { p: FindingPriority }) => <span className={`w-16 shrink-0 rounded-full py-0.5 text-center text-[11px] font-semibold ${PRIORITY[p]}`}>{PRIORITY_LABELS[p]}</span>;

function Advice({ f, title, inside, t, assignees }: { f: ManagementFinding; title: string; inside: boolean; t: TrackedAction | undefined; assignees: Assignee[] }) {
  return (
    <details>
      <summary className={SUMMARY}>
        <Priority p={f.priority} />
        <span className="min-w-0 flex-1 basis-52"><span className="block text-sm font-semibold text-[#17251E]">{title}</span>{inside ? null : <span className="block text-xs text-[#5E6B63]">{f.recommendedAction}</span>}</span>
        <span className={OWNER}><span className="font-semibold text-[#17251E] sm:block">{t?.assignedToName ?? RESPONSIBLE_FUNCTION_LABELS[f.responsibleFunction]}</span><span className="sm:hidden">, </span>{ACTION_STATUS_LABELS[t?.status ?? "OPEN"]}</span>
      </summary>
      <div className="mb-3 rounded-lg bg-[#F7F9F7] p-3 text-xs text-[#17251E]">
        <p className="text-sm">{f.finding}</p>
        <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <Fact label="From the records"><ul>{f.evidence.map((e) => <li key={`${e.label}:${e.value}`}>{e.label}: <b className="tabular-nums">{e.value}</b></li>)}</ul></Fact>
          <Fact label="Why it matters">{f.businessImpact}</Fact>
          <Fact label="By when">{f.timeframe}</Fact>
          <Fact label="How to see that it worked">{f.measurement}</Fact>
        </dl>
        {f.basis ? <p className="mt-3 text-[#5E6B63]">{BASIS_KIND_LABELS[f.basis.kind]}, {PRIORITY_LABELS[f.basis.confidence].toLowerCase()} confidence: {f.basis.confidenceWhy} {f.basis.calculation} {f.basis.assumptions.join(" ")}</p> : null}
        {f.links.length > 0 ? <p className="mt-2 flex flex-wrap gap-x-4">{f.links.map((l) => <Link key={l.href + l.label} href={l.href} className="font-semibold text-[#28583F] underline">{l.label}</Link>)}</p> : null}
        <ActionControls reportId={f.reportId} findingKey={f.key} status={t?.status ?? "OPEN"} assignedToId={t?.assignedToId ?? null} assignedToName={t?.assignedToName ?? null} statusNote={t?.statusNote ?? null} assignees={assignees} />
      </div>
    </details>
  );
}
