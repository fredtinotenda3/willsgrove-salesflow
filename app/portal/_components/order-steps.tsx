import { Check, X } from "lucide-react";
import { portalDateTime } from "@/lib/portal/format";

type Step = { key: string; label: string; done: boolean; at?: Date | string | null };

/**
 * Milestone 74 -- where an order is, as one numbered line from left to right: 1 to 5, joined, with the date under each
 * step that is done. It uses the page's width and two lines of its height. On a phone the steps stay in one row and
 * only the present step keeps its name in full view; every step is still read out in order.
 */
export function OrderSteps({ steps, stopped = null }: { steps: Step[]; stopped?: string | null }) {
  const at = steps.reduce((n, s, i) => (s.done ? i : n), -1);
  return (
    <ol className="flex" aria-label="Steps of this order">
      {steps.map((s, i) => {
        const here = i === at && !stopped;
        return (
          <li key={s.key} aria-current={here ? "step" : undefined} className="relative min-w-0 flex-1 text-center">
            {i > 0 ? <span aria-hidden className={`absolute right-1/2 top-2.5 h-0.5 w-full ${s.done ? "bg-[#1F7A4D]" : "bg-[#DDE3DD]"}`} /> : null}
            <span aria-hidden className={`relative z-10 mx-auto flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold ${here ? "bg-[#173D2E] text-white ring-2 ring-[#9BE0B4]" : s.done ? "bg-[#1F7A4D] text-white" : "border border-[#B9C6BC] bg-white text-[#5E6B63]"}`}>
              {s.done && !here ? <Check className="h-3 w-3" strokeWidth={3} /> : i + 1}
            </span>
            <span className={`mt-0.5 block truncate px-0.5 text-[11px] leading-tight sm:text-xs ${here ? "font-bold text-[#17251E]" : s.done ? "font-semibold text-[#24543F]" : "text-[#5E6B63]"}`}>{s.label}</span>
            {s.at !== undefined ? <span className="hidden text-[11px] leading-tight text-[#5E6B63] sm:block">{s.done && s.at ? portalDateTime(s.at) : <span className="sr-only">not yet</span>}</span> : <span className="sr-only">{s.done ? " done" : " not yet"}</span>}
          </li>
        );
      })}
      {stopped ? (
        <li className="relative min-w-0 flex-1 text-center">
          <span aria-hidden className="absolute right-1/2 top-2.5 h-0.5 w-full bg-red-200" />
          <span aria-hidden className="relative z-10 mx-auto flex h-5 w-5 items-center justify-center rounded-full bg-red-700 text-white"><X className="h-3 w-3" strokeWidth={3} /></span>
          <span className="mt-0.5 block text-[11px] font-bold leading-tight text-red-800 sm:text-xs">{stopped}</span>
        </li>
      ) : null}
    </ol>
  );
}
