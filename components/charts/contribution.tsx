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
export type SignedRow = { key: string; label: string; value: number; href?: string; tip: { name: string; value: string }[]; note?: string };

/** The best and the worst of a list, in money. With twelve or fewer, all of them. A bar opens its records. */
export function SignedBarsChart({ rows, noun, currency = "USD", what, empty, pick = "both ends", tone }: { rows: SignedRow[]; noun: string; currency?: string; /** Named to a screen reader. */ what: string; empty: string; /** Which bars, when there are more than twelve: the best and the worst, or the furthest from zero. */ pick?: "both ends" | "largest"; /** Every bar is a loss, written without a minus. */ tone?: "loss" }) {
  const router = useRouter();
  const shown = useMemo(() => {
    const best = [...rows].sort((a, b) => b.value - a.value);
    if (pick === "largest") return [...best].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, EACH * 2).sort((a, b) => b.value - a.value);
    return best.length <= EACH * 2 ? best : [...best.slice(0, EACH), ...best.slice(-EACH)];
  }, [rows, pick]);
  const say = (v: number) => money(currency, v);
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 4, right: 62, top: 4, bottom: 2, containLabel: true },
    xAxis: { type: "value", splitNumber: 4, axisLabel: { ...AXIS_LABEL, formatter: compact, hideOverlap: true }, splitLine: GRID_LINE },
    yAxis: { type: "category", inverse: true, data: shown.map((r) => r.key), axisTick: { show: false }, axisLine: { onZero: false, show: false }, axisLabel: { ...AXIS_LABEL, color: INK, formatter: (key: string) => shortName(shown.find((r) => r.key === key)?.label ?? "") } },
    tooltip: {
      ...TOOLTIP_BOX, trigger: "axis", axisPointer: { type: "shadow", shadowStyle: { color: "rgba(23,37,30,0.05)" } },
      formatter: (items: { dataIndex: number }[]) => { const r = shown[items[0]?.dataIndex ?? -1]; return r ? tooltip(r.label, r.tip, r.note) : ""; },
    },
    series: [{
      type: "bar", barWidth: 14, emphasis: { disabled: true }, cursor: "pointer",
      data: shown.map((r) => ({ value: r.value, itemStyle: { color: tone === "loss" ? COLOURS.lost : colour(r.value), borderRadius: r.value < 0 ? [3, 0, 0, 3] : [0, 3, 3, 0] } })),
      // Always on the right of its bar, so a loss never writes over the names.
      label: { show: true, position: "right", color: INK, fontSize: 11, fontWeight: "bold", formatter: (p: { value: number }) => money(currency, p.value) },
    }],
  }), [shown, currency, tone]);
  if (rows.length === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">{empty}</p>;
  return (
    <div>
      {rows.length > shown.length ? <p className="mb-1 text-[11px] text-[#5E6B63]">{pick === "largest" ? `The ${EACH * 2} largest` : `The ${EACH} best and the ${EACH} worst`} of {rows.length} {noun}.</p> : null}
      <EChart
        option={option} height={shown.length * 26 + 26}
        label={`${what} of ${noun}. ${shown.map((r) => `${r.label}: ${say(r.value)}`).join(". ")}.`}
        onPick={(i) => { const href = shown[i]?.href; if (href) router.push(href); }}
        table={<ul>{shown.map((r) => <li key={r.key} className="flex justify-between gap-4 border-b border-[#EEF1EE] px-2 py-1">{r.href ? <Link href={r.href} className="hover:underline">{r.label}</Link> : r.label}<span className="tabular-nums">{say(r.value)}</span></li>)}</ul>}
      />
    </div>
  );
}

/** Milestone 93 -- who earns and who loses. */
export function EarnersChart({ rows, hrefs, noun }: { rows: Result[]; /** By result key. */ hrefs: Record<string, string>; noun: string }) {
  return <SignedBarsChart what="Contribution" noun={noun} empty="Nothing with every cost known in this period." rows={rows.map((r) => ({
    key: r.key, label: r.label, value: r.contribution, href: hrefs[r.key],
    tip: [{ name: "Sales", value: usd(r.sales) }, { name: "Purchase cost", value: usd(-r.purchase) }, ...(r.thrown ? [{ name: "Thrown away", value: usd(-r.thrown) }] : []), { name: "Trip cost", value: usd(-r.tripCost) }, { name: "Contribution", value: usd(r.contribution) }],
    note: r.percent === null ? undefined : `${r.percent}% of sales, ${r.orders} order${r.orders === 1 ? "" : "s"}`,
  }))} />;
}
