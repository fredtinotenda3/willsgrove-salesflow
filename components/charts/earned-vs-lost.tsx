"use client";

/**
 * Money we get (invoiced) vs Estimated lost vs Confirmed lost, per period,
 * one chart per currency (never a combined USD+ZWG axis). Data comes from
 * lib/reporting/earned-vs-lost.ts. Confirmed lost is drawn as a dashed line
 * because it is a subset of estimated lost, not an extra amount.
 */
import { useState } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { EarnedVsLostSeries } from "@/lib/reporting/earned-vs-lost";

const CONFIG: ChartConfig = {
  invoiced: { label: "Money we get (invoiced)", color: "var(--chart-1)" },
  estimatedLost: { label: "Estimated lost sales", color: "var(--chart-2)" },
  confirmedLost: { label: "Confirmed lost", color: "var(--chart-4, #b45309)" },
};
const TICK = { fontSize: 11, fill: "var(--chart-muted-ink)" };

function fmt(currency: string, v: number) {
  return `${currency === "USD" ? "$" : `${currency} `}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

type Row = EarnedVsLostSeries["points"][number];

function TooltipBody(props: { active?: boolean; payload?: Array<{ payload: Row }>; currency: string }) {
  const row = props.payload?.[0]?.payload;
  if (!props.active || !row) return null;
  const potential = row.invoiced + row.estimatedLost;
  return (
    <div className="min-w-[200px] rounded-lg border border-gray-200 bg-white p-3 text-xs shadow-lg">
      <p className="mb-1.5 font-semibold text-gray-900">{row.label}</p>
      <p className="flex justify-between gap-4"><span className="text-gray-500">Invoiced</span><span className="font-medium">{fmt(props.currency, row.invoiced)}</span></p>
      <p className="flex justify-between gap-4"><span className="text-gray-500">Estimated lost</span><span className="font-medium">{fmt(props.currency, row.estimatedLost)}</span></p>
      <p className="flex justify-between gap-4"><span className="text-gray-500">Confirmed lost</span><span className="font-medium">{fmt(props.currency, row.confirmedLost)}</span></p>
      {potential > 0 && (
        <p className="mt-1.5 border-t border-gray-100 pt-1.5 text-gray-600">
          Lost {Math.round((row.estimatedLost / potential) * 100)}% of potential sales
        </p>
      )}
    </div>
  );
}

export function EarnedVsLostChart({ series, height = 240 }: { series: EarnedVsLostSeries[]; height?: number }) {
  const [currency, setCurrency] = useState(series[0]?.currency ?? "");
  const active = series.find((s) => s.currency === currency) ?? series[0];
  if (!active) return <div className="p-10 text-center text-sm text-[#849087]">No invoiced sales or shortages in this period.</div>;
  return (
    <div className="space-y-2">
      {series.length > 1 && (
        <div className="flex gap-1" role="tablist" aria-label="Currency">
          {series.map((s) => (
            <button
              key={s.currency}
              type="button"
              role="tab"
              aria-selected={s.currency === active.currency}
              onClick={() => setCurrency(s.currency)}
              className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${s.currency === active.currency ? "bg-[#173D2E] text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}
            >
              {s.currency}
            </button>
          ))}
        </div>
      )}
      <div className="grid grid-cols-3 gap-2 text-center">
        {(["invoiced", "estimatedLost", "confirmedLost"] as const).map((key) => (
          <div key={key} className="rounded-lg bg-[#F7F8F6] px-2 py-1.5">
            <p className="text-[10px] text-gray-500">{String(CONFIG[key]!.label)}</p>
            <p className="text-sm font-bold text-[#17251E]">{fmt(active.currency, active.totals[key])}</p>
          </div>
        ))}
      </div>
      <ChartContainer config={CONFIG} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart data={active.points} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={TICK} minTickGap={16} />
          <YAxis tickLine={false} axisLine={false} tick={TICK} width={64} tickFormatter={(v: number) => v.toLocaleString("en-US", { notation: "compact" })} />
          <ChartTooltip wrapperStyle={{ zIndex: 50, outline: "none" }} isAnimationActive={false} content={<TooltipBody currency={active.currency} />} />
          <ChartLegend content={<ChartLegendContent />} />
          <Bar dataKey="invoiced" fill="var(--color-invoiced)" radius={[3, 3, 0, 0]} maxBarSize={28} />
          <Line type="monotone" dataKey="estimatedLost" stroke="var(--color-estimatedLost)" strokeWidth={2} dot={false} />
          <Line type="monotone" dataKey="confirmedLost" stroke="var(--color-confirmedLost)" strokeWidth={2} strokeDasharray="5 4" dot={false} />
        </ComposedChart>
      </ChartContainer>
    </div>
  );
}
