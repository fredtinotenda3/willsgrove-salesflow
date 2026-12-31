"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo } from "react";
import type { ContributionWeek, Result } from "@/lib/profitability/results";
import { EChart } from "./echarts/chart";
import { AXIS_LABEL, COLOURS, GRID_LINE, INK, TOOLTIP_BOX, compact, money, shortName, tooltip } from "./echarts/theme";

/** Milestone 93 -- contribution charts. Green was earned, red was lost, and the sign is always written out. */
const usd = (v: number) => money("USD", v);
const short = (v: number) => `${v < 0 ? "-" : ""}$${compact(Math.abs(Math.round(v)))}`;
const colour = (v: number) => (v < 0 ? COLOURS.lost : COLOURS.invoiced);
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const th = "px-2 py-1 font-semibold text-[#5E6B63]";
const td = "border-b border-[#EEF1EE] px-2 py-1 text-right tabular-nums";

/** Is it getting better? One bar per week; a week without a known trip says so instead of showing zero. */
export function ContributionWeeksChart({ weeks }: { weeks: ContributionWeek[] }) {
  const router = useRouter();
  const last = (week: string) => new Date(Date.parse(`${week}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 4, right: 8, top: 22, bottom: 2, containLabel: true },
    xAxis: { type: "category", data: weeks.map((w) => day(w.week)), axisTick: { show: false }, axisLine: { onZero: true, lineStyle: { color: "#8A968E" } }, axisLabel: { ...AXIS_LABEL, hideOverlap: true, margin: 10 } },
    yAxis: { type: "value", splitNumber: 4, axisLabel: { ...AXIS_LABEL, formatter: compact }, splitLine: GRID_LINE },
    tooltip: {
      ...TOOLTIP_BOX, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(23,37,30,0.05)" } },
      formatter: (items: { dataIndex: number }[]) => {
        const w = weeks[items[0]?.dataIndex ?? -1];
        if (!w) return "";
        return tooltip(`Week of ${day(w.week)}`, [{ name: "Contribution", value: w.contribution === null ? "Not known" : usd(w.contribution) }, { name: "Sales", value: w.known ? usd(w.sales) : "Not known" }], w.trips === 0 ? "No trip left" : `${w.known} of ${w.trips} trip${w.trips === 1 ? "" : "s"} with every cost known`);
      },
    },
    series: [{
      type: "bar", barMaxWidth: 44, emphasis: { disabled: true }, cursor: "pointer",
      data: weeks.map((w) => (w.contribution === null ? null : { value: w.contribution, itemStyle: { color: colour(w.contribution), borderRadius: w.contribution < 0 ? [0, 0, 3, 3] : [3, 3, 0, 0] }, label: { position: w.contribution < 0 ? "bottom" : "top" } })),
      label: { show: true, color: INK, fontSize: 11, fontWeight: "bold", formatter: (p: { value: number }) => short(p.value) },
    }],
  }), [weeks]);
  if (weeks.every((w) => w.contribution === null)) return <p className="py-10 text-center text-sm text-[#5E6B63]">No trip of these weeks has every cost yet.</p>;
  return (
    <EChart
      option={option} height={210}
      label={`Contribution by week. ${weeks.map((w) => `Week of ${day(w.week)}: ${w.contribution === null ? "not known" : usd(w.contribution)}`).join(". ")}.`}
      onPick={(i) => { const w = weeks[i]; if (w) router.push(`/reports/profitability?tab=trips&from=${w.week}&to=${last(w.week)}`); }}
      table={<table className="w-full text-[#17251E]"><thead><tr>{["Week of", "Trips", "Every cost known", "Sales", "Contribution"].map((h, i) => <th key={h} scope="col" className={`${th} ${i ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead><tbody>{weeks.map((w) => <tr key={w.week}><th scope="row" className="border-b border-[#EEF1EE] px-2 py-1 text-left font-medium">{day(w.week)}</th><td className={td}>{w.trips}</td><td className={td}>{w.known}</td><td className={td}>{w.known ? usd(w.sales) : "Not known"}</td><td className={td}>{w.contribution === null ? "Not known" : usd(w.contribution)}</td></tr>)}</tbody></table>}
    />
  );
}

const EACH = 6;

/** Who earns and who loses: the best and the worst. With twelve or fewer, all of them. A bar opens its records. */
export function EarnersChart({ rows, hrefs, noun }: { rows: Result[]; /** By result key. */ hrefs: Record<string, string>; noun: string }) {
  const router = useRouter();
  const shown = useMemo(() => {
    const best = [...rows].sort((a, b) => b.contribution - a.contribution);
    return best.length <= EACH * 2 ? best : [...best.slice(0, EACH), ...best.slice(-EACH)];
  }, [rows]);
  const cut = rows.length > shown.length;
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 4, right: 58, top: 4, bottom: 2, containLabel: true },
    xAxis: { type: "value", splitNumber: 4, axisLabel: { ...AXIS_LABEL, formatter: compact, hideOverlap: true }, splitLine: GRID_LINE },
    yAxis: { type: "category", inverse: true, data: shown.map((r) => r.key), axisTick: { show: false }, axisLine: { onZero: false, show: false }, axisLabel: { ...AXIS_LABEL, color: INK, formatter: (key: string) => shortName(shown.find((r) => r.key === key)?.label ?? "") } },
    tooltip: {
      ...TOOLTIP_BOX, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(23,37,30,0.05)" } },
      formatter: (items: { dataIndex: number }[]) => {
        const r = shown[items[0]?.dataIndex ?? -1];
        return r ? tooltip(r.label, [{ name: "Sales", value: usd(r.sales) }, { name: "Purchase cost", value: usd(-r.purchase) }, ...(r.thrown ? [{ name: "Thrown away", value: usd(-r.thrown) }] : []), { name: "Trip cost", value: usd(-r.tripCost) }, { name: "Contribution", value: usd(r.contribution) }], r.percent === null ? undefined : `${r.percent}% of sales, ${r.orders} order${r.orders === 1 ? "" : "s"}`) : "";
      },
    },
    series: [{
      type: "bar", barWidth: 14, emphasis: { disabled: true }, cursor: "pointer",
      data: shown.map((r) => ({ value: r.contribution, itemStyle: { color: colour(r.contribution), borderRadius: r.contribution < 0 ? [3, 0, 0, 3] : [0, 3, 3, 0] } })),
      // Always on the right of its bar, so a loss never writes over the names.
      label: { show: true, position: "right", color: INK, fontSize: 11, fontWeight: "bold", formatter: (p: { value: number }) => usd(p.value) },
    }],
  }), [shown]);
  if (rows.length === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">Nothing with every cost known in this period.</p>;
  return (
    <div>
      {cut ? <p className="mb-1 text-[11px] text-[#5E6B63]">The {EACH} best and the {EACH} worst of {rows.length} {noun}.</p> : null}
      <EChart
        option={option} height={shown.length * 26 + 26}
        label={`Contribution of ${noun}. ${shown.map((r) => `${r.label}: ${usd(r.contribution)}`).join(". ")}.`}
        onPick={(i) => { const href = hrefs[shown[i]?.key ?? ""]; if (href) router.push(href); }}
        table={<ul>{shown.map((r) => <li key={r.key} className="flex justify-between gap-4 border-b border-[#EEF1EE] px-2 py-1">{hrefs[r.key] ? <Link href={hrefs[r.key]!} className="hover:underline">{r.label}</Link> : r.label}<span className="tabular-nums">{usd(r.contribution)}</span></li>)}</ul>}
      />
    </div>
  );
}
