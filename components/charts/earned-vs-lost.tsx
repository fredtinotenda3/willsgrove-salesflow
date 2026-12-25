"use client";

/**
 * Sales we got (invoiced) against sales we lost, per period, one chart per currency (never a combined USD+ZWG axis).
 * Data comes from lib/reporting/earned-vs-lost.ts. M58: the two are stacked, so each bar is what could have been sold
 * and the red part is what was missed.
 */
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { EarnedVsLostSeries } from "@/lib/reporting/earned-vs-lost";

const CONFIG: ChartConfig = {
  invoiced: { label: "Sales we got (invoiced)", color: "#1F7A4D" },
  estimatedLost: { label: "Sales we lost (not supplied)", color: "#C2410C" },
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
      <p className="flex justify-between gap-4"><span className="text-gray-500">Lost</span><span className="font-medium">{fmt(props.currency, row.estimatedLost)}</span></p>
      {potential > 0 && <p className="mt-1.5 border-t border-gray-100 pt-1.5 text-gray-600">Supplied {Math.round((row.invoiced / potential) * 100)}% of possible sales</p>}
    </div>
  );
}

export function EarnedVsLostChart({ series, height = 240 }: { series: EarnedVsLostSeries[]; height?: number }) {
  const [currency, setCurrency] = useState(series[0]?.currency ?? "");
  const active = series.find((s) => s.currency === currency) ?? series[0];
  if (!active) return <div className="p-10 text-center text-sm text-[#5E6B63]">No invoiced sales or shortages in this period.</div>;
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
      <dl className="grid grid-cols-3 gap-2 text-center">
        {(
          [
            ["Sales we got", fmt(active.currency, active.totals.invoiced), "text-emerald-800"],
            ["Sales we lost", fmt(active.currency, active.totals.estimatedLost), "text-orange-800"],
            ["Share supplied", active.totals.invoiced + active.totals.estimatedLost > 0 ? `${Math.round((active.totals.invoiced / (active.totals.invoiced + active.totals.estimatedLost)) * 100)}%` : "--", "text-[#17251E]"],
          ] as const
        ).map(([label, value, tone]) => (
          <div key={label} className="rounded-lg bg-[#F7F8F6] px-2 py-2">
            <dt className="text-[11px] font-semibold text-gray-600">{label}</dt>
            <dd className={`text-lg font-bold ${tone}`}>{value}</dd>
          </div>
        ))}
      </dl>
      <ChartContainer config={CONFIG} className="aspect-auto w-full" style={{ height }}>
        <BarChart data={active.points} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={TICK} minTickGap={16} />
          <YAxis tickLine={false} axisLine={false} tick={TICK} width={64} tickFormatter={(v: number) => v.toLocaleString("en-US", { notation: "compact" })} />
          <ChartTooltip wrapperStyle={{ zIndex: 50, outline: "none" }} isAnimationActive={false} content={<TooltipBody currency={active.currency} />} />
          <ChartLegend content={<ChartLegendContent />} />
          <Bar dataKey="invoiced" stackId="sales" fill="var(--color-invoiced)" maxBarSize={32} />
          <Bar dataKey="estimatedLost" stackId="sales" fill="var(--color-estimatedLost)" radius={[3, 3, 0, 0]} maxBarSize={32} />
        </BarChart>
      </ChartContainer>
    </div>
  );
}
