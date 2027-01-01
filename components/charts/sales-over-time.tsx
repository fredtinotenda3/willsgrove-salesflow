"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import type { SalesOverTime, SalesPoint } from "@/lib/reporting/sales-over-time";
import { EChart } from "./echarts/chart";
import { AXIS_LABEL, COLOURS, GRID_LINE, TOOLTIP_BOX, bar, compact, money, tooltip } from "./echarts/theme";

type Part = "invoiced" | "lost" | "waiting" | "other";
const short = (label: string) => label.replace("Week of ", "").replace(/ \d{4}$/, "");

/** Milestone 92 -- each bar is what customers ordered that day; its parts say what became of it. `hrefs[i]` opens the orders behind bar i. */
export function SalesOverTimeChart({ sales, hrefs, whyHref, height = 230 }: { sales: SalesOverTime; hrefs?: string[]; /** Opens the lines behind "Other difference". */ whyHref?: string; height?: number }) {
  const router = useRouter();
  const { totals: t, currency, splitsLost } = sales;
  const parts = useMemo(() => ([
    { key: "invoiced", name: "Invoiced", colour: COLOURS.invoiced },
    { key: "lost", name: splitsLost ? "Not supplied" : "Not invoiced", colour: COLOURS.lost },
    { key: "waiting", name: "Waiting for its invoice", colour: COLOURS.waiting },
    { key: "other", name: "Other difference", colour: COLOURS.other },
  ] satisfies { key: Part; name: string; colour: string }[]).filter((p) => p.key !== "other" || sales.points.some((x) => Math.abs(x.other) >= 0.01)), [splitsLost, sales.points]);
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 4, right: 8, top: 10, bottom: 2, containLabel: true },
    xAxis: { type: "category", data: sales.points.map((p) => short(p.label)), axisTick: { show: false }, axisLine: { lineStyle: { color: "#C3CCC4" } }, axisLabel: { ...AXIS_LABEL, hideOverlap: true } },
    yAxis: { type: "value", splitNumber: 4, axisLabel: { ...AXIS_LABEL, formatter: compact }, splitLine: GRID_LINE },
    tooltip: {
      ...TOOLTIP_BOX, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(23,37,30,0.05)" } },
      formatter: (items: { dataIndex: number }[]) => {
        const p = sales.points[items[0]?.dataIndex ?? -1];
        if (!p) return "";
        return tooltip(`${p.label}: ${p.orders} order${p.orders === 1 ? "" : "s"}`, [{ name: "Ordered", value: money(currency, p.ordered) }, ...parts.filter((x) => Math.abs(p[x.key]) >= 0.01).map((x) => ({ name: x.name, value: money(currency, p[x.key]), colour: x.colour }))]);
      },
    },
    series: parts.map((x) => ({ name: x.name, type: "bar", stack: "ordered", barMaxWidth: 34, itemStyle: { color: x.colour, borderColor: "#FFFFFF", borderWidth: 1 }, emphasis: { disabled: true }, cursor: hrefs ? "pointer" : "default", data: sales.points.map((p) => bar(p[x.key])) })),
  }), [sales, parts, currency, hrefs]);

  if (t.orders === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">No orders in this period.</p>;
  const cell = "border-b border-[#EEF1EE] px-2 py-1 text-right tabular-nums";
  return (
    <div>
      <dl className="mb-2 flex flex-wrap gap-x-6 gap-y-1">
        <div><dt className="text-[11px] font-semibold text-[#5E6B63]">Ordered</dt><dd className="text-sm font-bold tabular-nums text-[#17251E]">{money(currency, t.ordered)}</dd></div>
        {parts.map((x) => (
          <div key={x.key}>
            <dt className="flex items-center gap-1.5 text-[11px] font-semibold text-[#5E6B63]"><span aria-hidden className="h-2.5 w-2.5 rounded-sm" style={{ background: x.colour }} />{x.name}</dt>
            <dd className="text-sm font-bold tabular-nums text-[#17251E]">{money(currency, t[x.key])}</dd>
          </div>
        ))}
      </dl>
      <EChart
        option={option}
        height={height}
        label={`Ordered ${money(currency, t.ordered)} on ${t.orders} orders: ${parts.map((x) => `${x.name.toLowerCase()} ${money(currency, t[x.key])}`).join(", ")}.`}
        onPick={hrefs ? (i) => { const href = hrefs[i]; if (href) router.push(href); } : undefined}
        table={
          <table className="w-full text-[#17251E]">
            <thead><tr>{["Date", "Orders", "Ordered", ...parts.map((x) => x.name)].map((h, i) => <th key={h} scope="col" className={`px-2 py-1 font-semibold text-[#5E6B63] ${i === 0 ? "text-left" : "text-right"}`}>{h}</th>)}</tr></thead>
            <tbody>{sales.points.filter((p) => p.orders > 0).map((p: SalesPoint) => <tr key={p.bucket}><th scope="row" className="border-b border-[#EEF1EE] px-2 py-1 text-left font-medium">{p.label}</th><td className={cell}>{p.orders}</td><td className={cell}>{money(currency, p.ordered)}</td>{parts.map((x) => <td key={x.key} className={cell}>{money(currency, p[x.key])}</td>)}</tr>)}</tbody>
          </table>
        }
      />
      {parts.some((x) => x.key === "other") ? <p className="mt-1 text-[11px] text-[#5E6B63]">Other difference: a changed price or quantity, or an invoice line that is not linked to its order.{whyHref ? <> <Link href={whyHref} className="font-semibold text-[#28583F] underline" data-print-hide>See the lines</Link></> : null}</p> : null}
      {sales.unpriced > 0 || sales.unproven > 0 ? <p className="mt-1 text-[11px] text-[#5E6B63]">{sales.unpriced > 0 ? `${sales.unpriced} line${sales.unpriced === 1 ? "" : "s"} without a price not counted. ` : ""}{sales.unproven > 0 ? `${sales.unproven} imported invoice(s) do not show whether they include VAT.` : ""}</p> : null}
    </div>
  );
}
