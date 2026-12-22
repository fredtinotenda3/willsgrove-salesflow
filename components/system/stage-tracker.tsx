import Link from "next/link";
import { ArrowRight, Check, Circle, CircleDot, OctagonAlert } from "lucide-react";
import { currentStage, type TrackerStep } from "@/lib/ui/stage-tracker";

/**
 * Milestone 43 -- where a record is in its lifecycle and what happens next. Compact, one row; each step says its state in
 * text (screen readers) and by icon, never by colour alone. Steps SalesFlow does not record are simply not listed.
 */
const ICON = { done: Check, current: CircleDot, upcoming: Circle, blocked: OctagonAlert } as const;
const STATE_TEXT = { done: "done", current: "current step", upcoming: "not yet", blocked: "blocked" } as const;

export function StageTracker({ steps, nextAction, label = "Progress" }: { steps: TrackerStep[]; nextAction?: { label: string; href: string } | null; label?: string }) {
  const current = currentStage(steps);
  return (
    <div className="rounded-xl border border-stone-200 bg-white p-3">
      <ol aria-label={label} className="flex flex-wrap items-center gap-x-1 gap-y-2">
        {steps.map((s, i) => {
          const Icon = ICON[s.state];
          return (
            <li key={s.key} aria-current={s.state === "current" ? "step" : undefined} className="inline-flex items-center gap-1">
              {i > 0 ? <span aria-hidden className={`mx-1 h-px w-4 ${s.state === "upcoming" ? "bg-stone-200" : "bg-[#173D2E]/50"}`} /> : null}
              <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-semibold ${s.state === "current" ? "bg-[#173D2E] text-white" : s.state === "done" ? "text-[#173D2E]" : s.state === "blocked" ? "bg-red-50 text-red-800" : "text-stone-600"}`}>
                <Icon className="h-3.5 w-3.5" aria-hidden />
                {s.label}
                <span className="sr-only">({STATE_TEXT[s.state]}{s.detail ? `: ${s.detail}` : ""})</span>
              </span>
            </li>
          );
        })}
      </ol>
      {current?.detail || nextAction ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-stone-100 pt-2 text-xs text-stone-700">
          <span>{current?.detail}</span>
          {nextAction ? (
            <Link href={nextAction.href} className="inline-flex min-h-[36px] items-center gap-1 font-semibold text-[#173D2E] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
              Next: {nextAction.label}
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
