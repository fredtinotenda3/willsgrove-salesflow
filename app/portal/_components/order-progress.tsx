import type { ProgressStep } from "@/lib/portal/core";

/** Milestone 66 -- where an order is: received, accepted, invoiced, on its way, delivered. */
export function OrderProgress({ steps }: { steps: ProgressStep[] }) {
  const at = steps.reduce((n, s, i) => (s.done ? i : n), 0);
  return (
    <ol className="flex gap-1.5" aria-label="Progress">
      {steps.map((s, i) => (
        <li key={s.key} aria-current={i === at ? "step" : undefined} className="min-w-0 flex-1">
          <span aria-hidden className={`block h-1.5 rounded-full ${s.done ? "bg-[#9BE0B4]" : "bg-white/20"}`} />
          <span className={`mt-1.5 hidden truncate text-xs sm:block ${i === at ? "font-bold text-white" : s.done ? "text-[#C5DACD]" : "text-[#A9C4B4]"}`}>{s.label}</span>
          <span className="sr-only">{s.done ? " done" : " not yet"}</span>
        </li>
      ))}
    </ol>
  );
}
