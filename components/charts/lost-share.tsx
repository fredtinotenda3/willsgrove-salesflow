"use client";

import { useRouter } from "next/navigation";
import { useMemo } from "react";
import type { ShortagePoint } from "@/lib/lost-sales/shortage-report";
import { EChart } from "./echarts/chart";
import { AXIS_LABEL, COLOURS, GRID_LINE, INK, TOOLTIP_BOX, money, tooltip } from "./echarts/theme";

/**
 * Milestone 95 -- is supply getting better? The share not supplied, because the money alone also rises when customers
 * simply order more. A period without a compared order has no bar; it is not zero.
 */
export function LostShareChart({ points, currency, hrefs }: { points: ShortagePoint[]; currency: string; hrefs: string[] }) {
  const router = useRouter();
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 4, right: 8, top: 22, bottom: 2, containLabel: true },
    xAxis: { type: "category", data: points.map((p) => p.label.replace("Week of ", "").replace(/ \d{4}$/, "")), axisTick: { show: false }, axisLine: { lineStyle: { color: "#C3CCC4" } }, axisLabel: { ...AXIS_LABEL, hideOverlap: true } },
    yAxis: { type: "value", min: 0, splitNumber: 4, axisLabel: { ...AXIS_LABEL, formatter: (v: number) => `${v}%` }, splitLine: GRID_LINE },
    tooltip: {
      ...TOOLTIP_BOX, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(23,37,30,0.05)" } },
      formatter: (items: { dataIndex: number }[]) => {
        const p = points[items[0]?.dataIndex ?? -1];
        if (!p) return "";
        return p.orders === 0 ? tooltip(p.label, [{ name: "Orders compared", value: "None" }]) : tooltip(p.label, [{ name: "Asked for", value: money(currency, p.asked) }, { name: "Not supplied", value: money(currency, p.lost), colour: COLOURS.lost }, { name: "Share", value: p.lostPercent === null ? "Not known" : `${p.lostPercent}%` }], `${p.orders} order${p.orders === 1 ? "" : "s"} compared`);
      },
    },
    series: [{ type: "bar", barMaxWidth: 44, itemStyle: { color: COLOURS.lost, borderRadius: [3, 3, 0, 0] }, emphasis: { disabled: true }, cursor: "pointer", data: points.map((p) => p.lostPercent), label: { show: points.length <= 20, position: "top", color: INK, fontSize: 11, fontWeight: "bold", formatter: (p: { value: number }) => `${Math.round(p.value)}%` } }],
  }), [points, currency]);
  if (points.every((p) => p.lostPercent === null)) return <p className="py-10 text-center text-sm text-[#5E6B63]">No order of these dates is compared with its invoice yet.</p>;
  return (
    <EChart
      option={option} height={230}
      label={`Share of orders not supplied. ${points.filter((p) => p.lostPercent !== null).map((p) => `${p.label}: ${p.lostPercent}%`).join(". ")}.`}
      onPick={(i) => { const href = hrefs[i]; if (href) router.push(href); }}
      table={
        <table className="w-full text-[#17251E]">
          <thead><tr>{["Period", "Orders compared", "Asked for", "Not supplied", "Share"].map((h, i) => <th key={h} scope="col" className={`px-2 py-1 font-semibold text-[#5E6B63] ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
          <tbody>{points.map((p) => <tr key={p.bucket} className="border-b border-[#EEF1EE]"><th scope="row" className="px-2 py-1 text-left font-medium">{p.label}</th>{[p.orders, money(currency, p.asked), money(currency, p.lost), p.lostPercent === null ? "Not known" : `${p.lostPercent}%`].map((v, i) => <td key={i} className="px-2 py-1 text-right tabular-nums">{v}</td>)}</tr>)}</tbody>
        </table>
      }
    />
  );
}
