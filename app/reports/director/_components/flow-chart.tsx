"use client";

import { Bar, BarChart, CartesianGrid, Legend, Tooltip, XAxis, YAxis } from "recharts";
import { ChartContainer, type ChartConfig } from "@/components/ui/chart";
import { CompactTooltipRow, CompactTooltipShell } from "@/components/charts/compact-tooltip";
import type { DBarChart } from "@/lib/director/types";

const TICK = { fontSize: 11, fill: "var(--chart-muted-ink)" };
type TipProps = { active?: boolean; payload?: readonly { payload?: unknown }[] };

/** Milestone 17C -- this period against the comparison period, stage by stage (exact counts in the tooltip). */
export function FlowChart({ chart }: { chart: DBarChart }) {
  const data = chart.bars.map((b) => ({ name: b.label, current: b.current, previous: b.previous ?? 0, hasPrevious: b.previous !== null }));
  if (data.every((d) => d.current === 0 && d.previous === 0)) return <p className="p-6 text-center text-xs text-gray-500">Nothing moved through the flow in either period.</p>;
  const config: ChartConfig = { current: { label: chart.currentLabel, color: "var(--chart-1)" }, previous: { label: chart.previousLabel, color: "var(--chart-4)" } };
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: 240 }}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
        <XAxis dataKey="name" tickLine={false} axisLine={false} tick={TICK} />
        <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={TICK} width={36} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Tooltip
          cursor={{ fill: "var(--muted)", opacity: 0.5 }}
          wrapperStyle={{ zIndex: 50, outline: "none" }}
          content={({ active, payload }: TipProps) => {
            if (!active || !payload?.length) return null;
            const r = payload[0].payload as (typeof data)[number] | undefined;
            if (!r) return null;
            return (
              <CompactTooltipShell title={r.name}>
                <CompactTooltipRow color="var(--chart-1)" label={chart.currentLabel} value={String(r.current)} />
                <CompactTooltipRow color="var(--chart-4)" label={chart.previousLabel} value={r.hasPrevious ? String(r.previous) : "—"} />
              </CompactTooltipShell>
            );
          }}
        />
        <Bar dataKey="current" name={chart.currentLabel} fill="var(--color-current)" radius={4} maxBarSize={28} isAnimationActive={false} />
        <Bar dataKey="previous" name={chart.previousLabel} fill="var(--color-previous)" radius={4} maxBarSize={28} isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
  );
}
