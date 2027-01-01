"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import type { DeliveryPoint } from "@/lib/trips/delivery-report-core";
import { EChart } from "./echarts/chart";
import { AXIS_LABEL, COLOURS, GRID_LINE, TOOLTIP_BOX, bar, tooltip } from "./echarts/theme";

/** Milestone 96 -- each bar is the orders that left; its parts say how they ended. Grey is not known yet. */
const PARTS = [
  { key: "full", name: "Accepted in full", colour: COLOURS.invoiced },
  { key: "back", name: "Some or all came back", colour: COLOURS.lost },
  { key: "out", name: "No delivery recorded", colour: COLOURS.waiting },
] as const;
const partOf = (p: DeliveryPoint, key: (typeof PARTS)[number]["key"]) => (key === "back" ? p.part + p.refused : p[key]);

export function DeliveryOutcomesChart({ points, hrefs }: { points: DeliveryPoint[]; /** By point. */ hrefs: string[] }) {
  const router = useRouter();
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 4, right: 8, top: 10, bottom: 2, containLabel: true },
    xAxis: { type: "category", data: points.map((p) => p.label.replace("Week of ", "").replace(/ \d{4}$/, "")), axisTick: { show: false }, axisLine: { lineStyle: { color: "#C3CCC4" } }, axisLabel: { ...AXIS_LABEL, hideOverlap: true } },
    yAxis: { type: "value", minInterval: 1, splitNumber: 4, axisLabel: AXIS_LABEL, splitLine: GRID_LINE },
    tooltip: {
      ...TOOLTIP_BOX, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(23,37,30,0.05)" } },
      formatter: (items: { dataIndex: number }[]) => { const p = points[items[0]?.dataIndex ?? -1]; return p ? tooltip(p.label, PARTS.map((x) => ({ name: x.name, value: String(partOf(p, x.key)), colour: x.colour }))) : ""; },
    },
    series: PARTS.map((x) => ({ name: x.name, type: "bar", stack: "left", barMaxWidth: 34, itemStyle: { color: x.colour, borderColor: "#FFFFFF", borderWidth: 1 }, emphasis: { disabled: true }, cursor: "pointer", data: points.map((p) => bar(partOf(p, x.key))) })),
  }), [points]);
  const sum = (key: (typeof PARTS)[number]["key"]) => points.reduce((s, p) => s + partOf(p, key), 0);
  return (
    <div>
      <dl className="mb-2 flex flex-wrap gap-x-6 gap-y-1">
        {PARTS.map((x) => <div key={x.key}><dt className="flex items-center gap-1.5 text-[11px] font-semibold text-[#5E6B63]"><span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: x.colour }} />{x.name}</dt><dd className="text-sm font-bold tabular-nums text-[#17251E]">{sum(x.key)}</dd></div>)}
      </dl>
      <EChart
        option={option} height={220}
        label={`Orders that left: ${PARTS.map((x) => `${x.name.toLowerCase()} ${sum(x.key)}`).join(", ")}.`}
        onPick={(i) => { const href = hrefs[i]; if (href) router.push(href); }}
        table={
          <table className="w-full text-[#17251E]">
            <thead><tr>{["Left", ...PARTS.map((x) => x.name)].map((h, i) => <th key={h} scope="col" className={`px-2 py-1 font-semibold text-[#5E6B63] ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
            <tbody>{points.map((p) => <tr key={p.bucket} className="border-b border-[#EEF1EE]"><th scope="row" className="px-2 py-1 text-left font-medium">{p.label}</th>{PARTS.map((x) => <td key={x.key} className="px-2 py-1 text-right tabular-nums">{partOf(p, x.key)}</td>)}</tr>)}</tbody>
          </table>
        }
      />
    </div>
  );
}
