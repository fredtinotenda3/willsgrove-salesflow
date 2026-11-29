/**
 * The one-line "What to do" under a chart (text from lib/lost-sales/insights.ts).
 */
import { AlertTriangle, CheckCircle2, Eye } from "lucide-react";
import type { Insight } from "@/lib/lost-sales/insights";

const STYLE: Record<Insight["tone"], { box: string; icon: typeof AlertTriangle; label: string }> = {
  action: { box: "border-amber-200 bg-amber-50 text-amber-900", icon: AlertTriangle, label: "What to do" },
  watch: { box: "border-sky-200 bg-sky-50 text-sky-900", icon: Eye, label: "Watch" },
  ok: { box: "border-emerald-200 bg-emerald-50 text-emerald-900", icon: CheckCircle2, label: "OK" },
};

export function ChartInsight({ insight }: { insight: Insight }) {
  const s = STYLE[insight.tone];
  const Icon = s.icon;
  return (
    <p className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed ${s.box}`}>
      <Icon size={14} className="mt-0.5 shrink-0" aria-hidden />
      <span>
        <span className="font-semibold">{s.label}: </span>
        {insight.text}
      </span>
    </p>
  );
}
