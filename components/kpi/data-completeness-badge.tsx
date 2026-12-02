import { CircleAlert, CircleCheck, CircleDashed } from "lucide-react";

/**
 * Milestone 17 -- the data-completeness badge every M17 view and chart
 * carries, so a partly captured period is never read as a full result.
 *
 * `parts` are the counts that make up `total` (e.g. settled / provisional /
 * missing trips). Tone: complete = every item is in the strongest basis;
 * partial = some are provisional or missing; empty = nothing to show yet.
 */
export type CompletenessPart = { label: string; count: number; tone: "good" | "warn" | "missing" };

export function DataCompletenessBadge({ subject, total, parts }: { subject: string; total: number; parts: CompletenessPart[] }) {
  const complete = total > 0 && parts.every((p) => p.tone === "good" || p.count === 0);
  const Icon = total === 0 ? CircleDashed : complete ? CircleCheck : CircleAlert;
  const style = total === 0 ? "border-gray-200 bg-gray-50 text-gray-500" : complete ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-800";
  const summary =
    total === 0
      ? `No ${subject} recorded yet`
      : parts
          .filter((p) => p.count > 0)
          .map((p) => `${p.count} ${p.label}`)
          .join(" · ");
  return (
    <div role="status" className={`inline-flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${style}`}>
      <Icon size={14} className="mt-0.5 shrink-0" aria-hidden />
      <div>
        <p className="font-semibold">{total === 0 ? "Data completeness: nothing yet" : complete ? "Data complete" : "Data incomplete -- partly provisional"}</p>
        <p className="mt-0.5">
          {total > 0 ? `${total} ${subject}: ` : ""}
          {summary}
        </p>
      </div>
    </div>
  );
}
