"use client";

import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, Tooltip, XAxis, YAxis } from "recharts";
import { ChartContainer, type ChartConfig } from "@/components/ui/chart";
import { CompactTooltipRow, CompactTooltipShell } from "@/components/charts/compact-tooltip";
import type { ChartFormat, DChart } from "@/lib/director/types";

/**
 * Milestone 18 -- one renderer for every Director chart: grouped/stacked
 * vertical bars with an optional line on a right axis, horizontal bars, or a
 * pie. Fixed colours per meaning (lib/director/build.ts COLORS), a legend on
 * every chart, exact figures in the tooltip, today's bar outlined, and an
 * honest empty state.
 */

const TICK = { fontSize: 11, fill: "var(--chart-muted-ink)" };
type TipProps = { active?: boolean; payload?: readonly { payload?: unknown }[] };

export function formatValue(v: number | null | undefined, f: ChartFormat): string {
  if (v === null || v === undefined) return "—";
  if (f === "usd") return `USD ${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (f === "percent") return `${v}%`;
  return v.toLocaleString("en-GB");
}

function axisTick(f: ChartFormat) {
  return (v: number) => (f === "percent" ? `${v}%` : Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(Math.abs(v) >= 10000 ? 0 : 1)}k` : String(Math.round(v)));
}

export function DirectorChart({ chart }: { chart: DChart }) {
  const hasData = chart.rows.some((r) => Object.values(r.values).some((v) => v !== null && v !== 0));
  if (!hasData) return <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-gray-200 px-4 text-center text-xs text-gray-500">{chart.emptyText}</div>;
  const config: ChartConfig = Object.fromEntries(chart.series.map((s) => [s.key, { label: s.label, color: s.color }]));
  const data = chart.rows.map((r) => ({ label: r.label, highlight: !!r.highlight, ...Object.fromEntries(chart.series.map((s) => [s.key, r.values[s.key] ?? null])) }));
  const fmtOf = (key: string) => (chart.series.find((s) => s.key === key)?.axis === "right" ? (chart.rightFormat ?? chart.format) : chart.format);
  const tooltip = ({ active, payload }: TipProps) => {
    if (!active || !payload?.length) return null;
    const row = payload[0].payload as Record<string, unknown> | undefined;
    if (!row) return null;
    return (
      <CompactTooltipShell title={String(row.label)}>
        {chart.series.map((s) => <CompactTooltipRow key={s.key} color={s.color} label={s.label} value={formatValue(row[s.key] as number | null, fmtOf(s.key))} />)}
      </CompactTooltipShell>
    );
  };

  if (chart.kind === "pie") {
    const key = chart.series[0].key;
    const slices = chart.rows.map((r, i) => ({ name: r.label, value: r.values[key] ?? 0, color: chart.series[i % chart.series.length]?.color })).filter((s) => s.value > 0);
    return (
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height: 260 }}>
        <PieChart>
          <Tooltip wrapperStyle={{ zIndex: 50, outline: "none" }} content={({ active, payload }: TipProps) => {
            const s = active && payload?.length ? (payload[0].payload as { name: string; value: number } | undefined) : undefined;
            return s ? <CompactTooltipShell title={s.name}><CompactTooltipRow label="Value" value={formatValue(s.value, chart.format)} /></CompactTooltipShell> : null;
          }} />
          <Pie data={slices} dataKey="value" nameKey="name" innerRadius={55} outerRadius={95} isAnimationActive={false}>
            {slices.map((s) => <Cell key={s.name} fill={s.color} />)}
          </Pie>
          <Legend wrapperStyle={{ fontSize: 11 }} />
        </PieChart>
      </ChartContainer>
    );
  }

  if (chart.kind === "hbars") {
    return (
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height: Math.max(170, data.length * (chart.series.length > 1 ? 34 : 26) + 50) }}>
        <BarChart data={data} layout="vertical" margin={{ top: 4, right: 24, left: 4, bottom: 0 }}>
          <CartesianGrid horizontal={false} stroke="var(--chart-grid)" />
          <XAxis type="number" tick={TICK} tickFormatter={axisTick(chart.format)} />
          <YAxis dataKey="label" type="category" tick={TICK} width={170} tickFormatter={(v: string) => (v.length > 26 ? `${v.slice(0, 25)}…` : v)} />
          <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.5 }} wrapperStyle={{ zIndex: 50, outline: "none" }} content={tooltip} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          {chart.series.map((s) => <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} stackId={s.stack} radius={3} maxBarSize={18} isAnimationActive={false} />)}
        </BarChart>
      </ChartContainer>
    );
  }

  const hasRight = chart.series.some((s) => s.axis === "right");
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: 270 }}>
      <ComposedChart data={data} margin={{ top: 8, right: hasRight ? 4 : 12, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
        <XAxis dataKey="label" tick={TICK} interval={0} tickFormatter={(v: string) => (v.length > 10 ? `${v.slice(0, 9)}…` : v)} />
        <YAxis yAxisId="left" tick={TICK} tickFormatter={axisTick(chart.format)} width={46} />
        {hasRight ? <YAxis yAxisId="right" orientation="right" tick={TICK} tickFormatter={axisTick(chart.rightFormat ?? chart.format)} width={46} /> : null}
        <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.5 }} wrapperStyle={{ zIndex: 50, outline: "none" }} content={tooltip} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {chart.series.map((s) =>
          s.kind === "line" ? (
            <Line key={s.key} yAxisId={s.axis === "right" ? "right" : "left"} dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={2} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} />
          ) : (
            <Bar key={s.key} yAxisId={s.axis === "right" ? "right" : "left"} dataKey={s.key} name={s.label} fill={s.color} stackId={s.stack} radius={3} maxBarSize={32} isAnimationActive={false}>
              {data.map((d, i) => <Cell key={i} stroke={d.highlight ? "#17251E" : undefined} strokeWidth={d.highlight ? 2 : 0} />)}
            </Bar>
          )
        )}
      </ComposedChart>
    </ChartContainer>
  );
}
