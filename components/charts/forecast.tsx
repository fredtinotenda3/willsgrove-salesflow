"use client";

import { useMemo } from "react";
import { EChart } from "./echarts/chart";
import { AXIS_LABEL, COLOURS, GRID_LINE, TOOLTIP_BOX, compact, money, tooltip } from "./echarts/theme";

/** Milestone 71, on ECharts since M97 -- weekly invoiced sales, then the weeks ahead with the range past misses suggest. Data: lib/outlook. */
export type ForecastChartPoint = { label: string; actual: number | null; expected: number | null; range: [number, number] | null };

export function ForecastChart({ points, currency, height = 250 }: { points: ForecastChartPoint[]; currency: string; height?: number }) {
  const ahead = points.some((p) => p.actual === null);
  const option = useMemo(() => {
    const line = { type: "line", symbol: "circle", symbolSize: 5, lineStyle: { color: COLOURS.invoiced, width: 2 }, itemStyle: { color: COLOURS.invoiced }, emphasis: { disabled: true } };
    // The range is drawn as its lower edge, not seen, with the width of the range on top.
    const band = { type: "line", stack: "range", symbol: "none", lineStyle: { opacity: 0 }, emphasis: { disabled: true }, silent: true };
    return {
      animation: false,
      grid: { left: 4, right: 12, top: 10, bottom: 2, containLabel: true },
      xAxis: { type: "category", boundaryGap: false, data: points.map((p) => p.label), axisTick: { show: false }, axisLine: { lineStyle: { color: "#C3CCC4" } }, axisLabel: { ...AXIS_LABEL, hideOverlap: true } },
      yAxis: { type: "value", min: 0, splitNumber: 4, axisLabel: { ...AXIS_LABEL, formatter: compact }, splitLine: GRID_LINE },
      tooltip: {
        ...TOOLTIP_BOX, trigger: "axis",
        formatter: (items: { dataIndex: number }[]) => {
          const p = points[items[0]?.dataIndex ?? -1];
          if (!p) return "";
          return p.actual !== null ? tooltip(`Week of ${p.label}`, [{ name: "Invoiced", value: money(currency, p.actual), colour: COLOURS.invoiced }]) : tooltip(`Week of ${p.label}`, [{ name: "Expected", value: money(currency, p.expected ?? 0), colour: COLOURS.invoiced }, ...(p.range ? [{ name: "Likely between", value: `${money(currency, p.range[0])} and ${money(currency, p.range[1])}` }] : [])], "A forecast, not a promise");
        },
      },
      series: [
        { ...band, data: points.map((p) => p.range?.[0] ?? null) },
        { ...band, areaStyle: { color: COLOURS.invoiced, opacity: 0.16 }, data: points.map((p) => (p.range ? p.range[1] - p.range[0] : null)) },
        { ...line, data: points.map((p) => p.actual) },
        { ...line, lineStyle: { ...line.lineStyle, type: "dashed" }, data: points.map((p) => p.expected) },
      ],
    };
  }, [points, currency]);
  return (
    <div>
      <ul className="mb-1 flex flex-wrap gap-4 text-[11px] font-semibold text-[#5E6B63]">
        <li className="flex items-center gap-1.5"><span aria-hidden className="h-0.5 w-5" style={{ background: COLOURS.invoiced }} />Invoiced</li>
        {ahead ? <li className="flex items-center gap-1.5"><span aria-hidden className="w-5 border-t-2 border-dashed" style={{ borderColor: COLOURS.invoiced }} />Expected</li> : null}
        {ahead ? <li className="flex items-center gap-1.5"><span aria-hidden className="h-3 w-5 rounded-sm" style={{ background: COLOURS.invoiced, opacity: 0.16 }} />Likely range, about 8 times in 10</li> : null}
      </ul>
      <EChart
        option={option} height={height}
        label={`Invoiced sales by week. ${points.map((p) => `${p.label}: ${p.actual !== null ? money(currency, p.actual) : `expected ${money(currency, p.expected ?? 0)}`}`).join(". ")}.`}
        table={
          <table className="w-full text-[#17251E]">
            <thead><tr>{["Week of", "Invoiced", "Expected", "Likely range"].map((h, i) => <th key={h} scope="col" className={`px-2 py-1 font-semibold text-[#5E6B63] ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
            <tbody>{points.map((p) => <tr key={p.label} className="border-b border-[#EEF1EE]"><th scope="row" className="px-2 py-1 text-left font-medium">{p.label}</th>{[p.actual === null ? "" : money(currency, p.actual), p.actual !== null || p.expected === null ? "" : money(currency, p.expected), p.actual !== null || !p.range ? "" : `${money(currency, p.range[0])} to ${money(currency, p.range[1])}`].map((v, i) => <td key={i} className="px-2 py-1 text-right tabular-nums">{v}</td>)}</tr>)}</tbody>
          </table>
        }
      />
    </div>
  );
}
