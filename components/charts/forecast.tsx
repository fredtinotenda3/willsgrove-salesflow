"use client";

/** Milestone 71 -- weekly invoiced sales, then the weeks ahead with the range past misses suggest. Data: lib/outlook. */
import { Area, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import { formatCompactMoney, formatMoney } from "@/lib/format/analytics";

export type ForecastChartPoint = { label: string; actual: number | null; expected: number | null; range: [number, number] | null };

const SALES = "#1F7A4D";
const CONFIG: ChartConfig = { actual: { label: "Invoiced", color: SALES }, expected: { label: "Expected", color: SALES } };
const TICK = { fontSize: 11, fill: "var(--chart-muted-ink)" };

function Tip({ active, payload, currency }: { active?: boolean; payload?: Array<{ payload: ForecastChartPoint }>; currency: string }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-3 text-xs text-[#17251E] shadow-lg">
      <p className="mb-1 font-bold">Week of {p.label}</p>
      {p.actual !== null ? <p>Invoiced <span className="font-semibold tabular-nums">{formatMoney(p.actual, currency)}</span></p> : <p>Expected <span className="font-semibold tabular-nums">{formatMoney(p.expected, currency)}</span></p>}
      {p.actual === null && p.range ? <p className="text-[#5E6B63]">Between {formatMoney(p.range[0], currency)} and {formatMoney(p.range[1], currency)}</p> : null}
    </div>
  );
}

export function ForecastChart({ points, currency, height = 220 }: { points: ForecastChartPoint[]; currency: string; height?: number }) {
  const ahead = points.some((p) => p.actual === null);
  return (
    <figure>
      <ul className="mb-1 flex flex-wrap gap-4 text-[11px] font-semibold text-[#5E6B63]">
        <li className="flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-5" style={{ background: SALES }} />Invoiced</li>
        {ahead ? <li className="flex items-center gap-1.5"><span aria-hidden className="w-5 border-t-2 border-dashed" style={{ borderColor: SALES }} />Expected</li> : null}
        {ahead ? <li className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-5 rounded-sm" style={{ background: SALES, opacity: 0.16 }} />Likely range, about 8 times in 10</li> : null}
      </ul>
      <ChartContainer config={CONFIG} className="w-full" style={{ height }}>
        <ComposedChart data={points} margin={{ top: 6, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="#E8EBE6" />
          <XAxis dataKey="label" tick={TICK} tickLine={false} axisLine={false} minTickGap={24} />
          <YAxis tick={TICK} tickLine={false} axisLine={false} width={48} domain={[0, "auto"]} tickFormatter={(v: number) => formatCompactMoney(v, currency)} />
          <ChartTooltip content={<Tip currency={currency} />} />
          <Area dataKey="range" type="linear" stroke="none" fill={SALES} fillOpacity={0.16} isAnimationActive={false} activeDot={false} />
          <Line dataKey="actual" type="linear" stroke={SALES} strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line dataKey="expected" type="linear" stroke={SALES} strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ChartContainer>
    </figure>
  );
}
