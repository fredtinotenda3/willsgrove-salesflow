"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import { AGE_BANDS, type WaitingRow } from "@/lib/director/overview-core";
import { EChart } from "./echarts/chart";
import { AGE_COLOURS, AXIS_LABEL, INK, TOOLTIP_BOX, bar, tooltip } from "./echarts/theme";

/** Milestone 92 -- where orders are waiting now and for how long. A bar opens its orders. */
export function WaitingOrdersChart({ rows, listHref }: { rows: WaitingRow[]; /** Managers have a page with the orders by age; others open the step itself. */ listHref: string | null }) {
  const router = useRouter();
  const total = rows.reduce((sum, r) => sum + r.count, 0);
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 4, right: 34, top: 2, bottom: 2, containLabel: true },
    xAxis: { type: "value", show: false, max: Math.max(1, ...rows.map((r) => r.count)) },
    yAxis: { type: "category", inverse: true, data: rows.map((r) => r.name), axisTick: { show: false }, axisLine: { show: false }, axisLabel: { ...AXIS_LABEL, color: INK, fontSize: 12 } },
    tooltip: {
      ...TOOLTIP_BOX, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(23,37,30,0.05)" } },
      formatter: (items: { dataIndex: number }[]) => {
        const r = rows[items[0]?.dataIndex ?? -1];
        return r ? tooltip(`${r.name}: ${r.count}`, r.bands.map((b, i) => ({ name: b.name, value: String(b.count), colour: AGE_COLOURS[i] })), r.late > 0 ? `${r.late} late` : undefined) : "";
      },
    },
    series: [
      ...AGE_BANDS.map((b, i) => ({ name: b.name, type: "bar", stack: "age", barWidth: 20, itemStyle: { color: AGE_COLOURS[i], borderColor: "#FFFFFF", borderWidth: 1 }, emphasis: { disabled: true }, data: rows.map((r) => bar(r.bands[i]!.count)) })),
      // Drawn with no length: it carries the total written at the end of each bar.
      { type: "bar", stack: "age", silent: true, itemStyle: { color: "transparent" }, label: { show: true, position: "right", color: INK, fontWeight: "bold", fontSize: 13, formatter: (p: { dataIndex: number }) => String(rows[p.dataIndex]!.count) }, data: rows.map(() => 0) },
    ],
  }), [rows]);

  if (total === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">No order is waiting.</p>;
  const linkTo = (r: WaitingRow, band?: string) => (listHref ? `${listHref}?step=${r.key}${band ? `&age=${band}` : ""}` : r.href);
  return (
    <div>
      <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-semibold text-[#5E6B63]">
        {AGE_BANDS.map((b, i) => <li key={b.key} className="flex items-center gap-1.5"><span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: AGE_COLOURS[i] }} />{b.name}</li>)}
      </ul>
      <EChart
        option={option}
        height={rows.length * 38}
        label={`Orders waiting now. ${rows.map((r) => `${r.name}: ${r.count}${r.late > 0 ? `, ${r.late} late` : ""}`).join(". ")}.`}
        onPick={(i, s) => { const r = rows[i]; if (r) router.push(linkTo(r, AGE_BANDS[s]?.key)); }}
        table={
          <table className="w-full text-[#17251E]">
            <thead><tr>{["Step", "Waiting", ...AGE_BANDS.map((b) => b.name), "Late"].map((h, i) => <th key={h} scope="col" className={`px-2 py-1 font-semibold text-[#5E6B63] ${i === 0 ? "text-left" : "text-right"}`}>{h}</th>)}</tr></thead>
            <tbody>{rows.map((r) => <tr key={r.key} className="border-b border-[#EEF1EE]"><th scope="row" className="px-2 py-1 text-left font-medium"><Link href={linkTo(r)} className="hover:underline">{r.name}</Link></th>{[r.count, ...r.bands.map((b) => b.count), r.late].map((v, i) => <td key={i} className="px-2 py-1 text-right tabular-nums">{v}</td>)}</tr>)}</tbody>
          </table>
        }
      />
    </div>
  );
}
