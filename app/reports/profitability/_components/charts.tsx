"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, ReferenceLine, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { ChartContainer, type ChartConfig } from "@/components/ui/chart";
import { CompactTooltipRow, CompactTooltipShell } from "@/components/charts/compact-tooltip";
import { bridgeBars, type WaterfallStep } from "@/lib/profitability/bridge";

/**
 * Milestone 17D -- profitability charts. Every value is USD; tooltips show
 * exact figures (2 decimals); every chart has an honest empty state. The
 * insight title, the "how to read this" line and the completeness badge are
 * rendered around each chart by the page (ChartCard).
 */

const TICK = { fontSize: 11, fill: "var(--chart-muted-ink)" };
const PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)", "var(--chart-7)", "var(--chart-8)"];
const usd = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `USD ${v.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const compact = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(Math.abs(v) >= 10000 ? 0 : 1)}k` : v.toFixed(0));
type TipProps = { active?: boolean; payload?: readonly { payload?: unknown }[] };

function Empty({ text }: { text: string }) {
  return <div className="flex h-40 items-center justify-center rounded-lg border border-dashed border-gray-200 px-4 text-center text-xs text-gray-500">{text}</div>;
}

export type OrderPoint = { reference: string; customer: string; sales: number; cost: number; deliveryAdjusted: number; trueMargin: number | null; loss: boolean; basis: string; trip: string };

/** Each order: sales value (x) against its share of delivery cost (y). Above the diagonal = lost money on delivery. */
export function OrdersScatter({ points }: { points: OrderPoint[] }) {
  if (points.length === 0) return <Empty text="No delivered order in the period has both a price and an allocated trip cost." />;
  const shown = points.slice(0, 600);
  const max = Math.max(...shown.map((p) => Math.max(p.sales, p.cost)), 1);
  const config: ChartConfig = { ok: { label: "Covers its delivery cost", color: "var(--chart-3)" }, loss: { label: "Lost money on delivery", color: "var(--chart-8)" } };
  const tip = ({ active, payload }: TipProps) => {
    if (!active || !payload?.length) return null;
    const p = payload[0].payload as OrderPoint | undefined;
    if (!p) return null;
    return (
      <CompactTooltipShell title={`${p.reference} · ${p.customer}`}>
        <CompactTooltipRow label="Sales value" value={usd(p.sales)} />
        <CompactTooltipRow label="Delivery cost share" value={usd(p.cost)} />
        <CompactTooltipRow label="Delivery-adjusted" value={usd(p.deliveryAdjusted)} />
        <CompactTooltipRow label="True margin" value={p.trueMargin === null ? "cost not loaded" : usd(p.trueMargin)} />
        <p className="mt-1 text-[10px] text-muted-foreground">Trip {p.trip} · value {p.basis}</p>
      </CompactTooltipShell>
    );
  };
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: 300 }}>
      <ScatterChart margin={{ top: 8, right: 16, left: 8, bottom: 8 }}>
        <CartesianGrid stroke="var(--chart-grid)" />
        <XAxis type="number" dataKey="sales" name="Sales" tick={TICK} tickFormatter={compact} domain={[0, max]} label={{ value: "Order sales value (USD)", position: "insideBottom", offset: -4, fontSize: 11 }} />
        <YAxis type="number" dataKey="cost" name="Delivery cost" tick={TICK} tickFormatter={compact} domain={[0, max]} width={48} />
        <ZAxis range={[36, 36]} />
        <ReferenceLine segment={[{ x: 0, y: 0 }, { x: max, y: max }]} stroke="var(--chart-muted-ink)" strokeDasharray="4 4" ifOverflow="extendDomain" />
        <Tooltip content={tip} wrapperStyle={{ zIndex: 50, outline: "none" }} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Scatter name="Covers its delivery cost" data={shown.filter((p) => !p.loss)} fill="var(--color-ok)" isAnimationActive={false} />
        <Scatter name="Lost money on delivery" data={shown.filter((p) => p.loss)} fill="var(--color-loss)" isAnimationActive={false} />
      </ScatterChart>
    </ChartContainer>
  );
}

export type BarRowData = { label: string; value: number; secondary?: { label: string; value: string }[] };

/** Signed horizontal bars (e.g. delivery-adjusted result per trip / corridor / customer). */
export function SignedBars({ rows, valueLabel, emptyText }: { rows: BarRowData[]; valueLabel: string; emptyText: string }) {
  if (rows.length === 0) return <Empty text={emptyText} />;
  const config: ChartConfig = { value: { label: valueLabel, color: "var(--chart-1)" } };
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: Math.max(180, rows.length * 26 + 30) }}>
      <BarChart data={rows} layout="vertical" margin={{ top: 4, right: 24, left: 4, bottom: 0 }}>
        <CartesianGrid horizontal={false} stroke="var(--chart-grid)" />
        <XAxis type="number" tick={TICK} tickFormatter={compact} />
        <YAxis dataKey="label" type="category" tick={TICK} width={150} tickFormatter={(v: string) => (v.length > 22 ? `${v.slice(0, 21)}…` : v)} />
        <ReferenceLine x={0} stroke="var(--chart-muted-ink)" />
        <Tooltip
          cursor={{ fill: "var(--muted)", opacity: 0.5 }}
          wrapperStyle={{ zIndex: 50, outline: "none" }}
          content={({ active, payload }: TipProps) => {
            if (!active || !payload?.length) return null;
            const r = payload[0].payload as BarRowData | undefined;
            if (!r) return null;
            return (
              <CompactTooltipShell title={r.label}>
                <CompactTooltipRow label={valueLabel} value={usd(r.value)} />
                {r.secondary?.map((s) => <CompactTooltipRow key={s.label} label={s.label} value={s.value} />)}
              </CompactTooltipShell>
            );
          }}
        />
        <Bar dataKey="value" radius={3} maxBarSize={18} isAnimationActive={false}>
          {rows.map((r, i) => <Cell key={i} fill={r.value < 0 ? "var(--chart-8)" : "var(--chart-3)"} />)}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}

export type CostSlice = { category: string; amount: number; percent: number };
export type WeekPoint = { week: string; sales: number; cost: number; deliveryAdjusted: number; costPercentOfSales: number | null; trips: number; byCategory: Record<string, number> };

/** Cost structure: donut (default -- the Director's preference) or stacked bar, with exact figures. */
export function CostStructure({ slices }: { slices: CostSlice[] }) {
  const [mode, setMode] = useState<"donut" | "stacked">("donut");
  if (slices.length === 0) return <Empty text="No USD trip cost recorded for trips in the period." />;
  const config: ChartConfig = Object.fromEntries(slices.map((s, i) => [`c${i}`, { label: s.category, color: PALETTE[i % PALETTE.length] }]));
  const total = slices.reduce((s, x) => s + x.amount, 0);
  const stacked = [Object.fromEntries([["name", "Cost"], ...slices.map((s, i) => [`c${i}`, s.amount])])];
  return (
    <div>
      <div className="mb-2 flex gap-1" role="group" aria-label="Chart type">
        {(["donut", "stacked"] as const).map((m) => (
          <button key={m} type="button" onClick={() => setMode(m)} aria-pressed={mode === m} className={`rounded-md px-2 py-1 text-[11px] font-semibold ${mode === m ? "bg-[#17251E] text-white" : "bg-gray-100 text-gray-600"}`}>
            {m === "donut" ? "Pie" : "Stacked bar"}
          </button>
        ))}
      </div>
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height: 260 }}>
        {mode === "donut" ? (
          <PieChart>
            <Tooltip wrapperStyle={{ zIndex: 50, outline: "none" }} content={({ active, payload }: TipProps) => {
              if (!active || !payload?.length) return null;
              const s = payload[0].payload as CostSlice | undefined;
              return s ? <CompactTooltipShell title={s.category}><CompactTooltipRow label="Cost" value={usd(s.amount)} /><CompactTooltipRow label="Share" value={`${s.percent}%`} /></CompactTooltipShell> : null;
            }} />
            <Pie data={slices} dataKey="amount" nameKey="category" innerRadius={60} outerRadius={100} paddingAngle={1} isAnimationActive={false}>
              {slices.map((s, i) => <Cell key={s.category} fill={PALETTE[i % PALETTE.length]} />)}
            </Pie>
            <Legend wrapperStyle={{ fontSize: 11 }} layout="vertical" align="right" verticalAlign="middle" />
          </PieChart>
        ) : (
          <BarChart data={stacked} layout="vertical" margin={{ top: 8, right: 16, left: 8, bottom: 8 }}>
            <XAxis type="number" tick={TICK} tickFormatter={compact} domain={[0, total]} />
            <YAxis type="category" dataKey="name" hide />
            <Tooltip wrapperStyle={{ zIndex: 50, outline: "none" }} content={() => (
              <CompactTooltipShell title={`Total ${usd(total)}`}>{slices.map((s, i) => <CompactTooltipRow key={s.category} color={PALETTE[i % PALETTE.length]} label={`${s.category} (${s.percent}%)`} value={usd(s.amount)} />)}</CompactTooltipShell>
            )} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            {slices.map((s, i) => <Bar key={s.category} dataKey={`c${i}`} name={s.category} stackId="a" fill={PALETTE[i % PALETTE.length]} isAnimationActive={false} />)}
          </BarChart>
        )}
      </ChartContainer>
    </div>
  );
}

/** Weekly cost by category (stacked) with cost as % of sales (line, right axis). */
export function CostTrend({ points, categories }: { points: WeekPoint[]; categories: string[] }) {
  if (points.every((p) => p.cost === 0 && Object.keys(p.byCategory).length === 0)) return <Empty text="No trip cost in the last eight weeks." />;
  const data = points.map((p) => ({ ...p, ...Object.fromEntries(categories.map((c, i) => [`c${i}`, p.byCategory[c] ?? 0])) }));
  const config: ChartConfig = { ...Object.fromEntries(categories.map((c, i) => [`c${i}`, { label: c, color: PALETTE[i % PALETTE.length] }])), costPercentOfSales: { label: "Cost % of sales", color: "var(--chart-muted-ink)" } };
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: 280 }}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
        <XAxis dataKey="week" tick={TICK} tickFormatter={(v: string) => v.slice(5)} />
        <YAxis yAxisId="usd" tick={TICK} tickFormatter={compact} width={44} />
        <YAxis yAxisId="pct" orientation="right" tick={TICK} tickFormatter={(v: number) => `${v}%`} width={40} />
        <Tooltip wrapperStyle={{ zIndex: 50, outline: "none" }} content={({ active, payload }: TipProps) => {
          if (!active || !payload?.length) return null;
          const p = payload[0].payload as WeekPoint | undefined;
          if (!p) return null;
          return (
            <CompactTooltipShell title={`Week of ${p.week}`}>
              {categories.filter((c) => p.byCategory[c]).map((c) => <CompactTooltipRow key={c} color={PALETTE[categories.indexOf(c) % PALETTE.length]} label={c} value={usd(p.byCategory[c])} />)}
              <CompactTooltipRow label="Cost % of sales" value={p.costPercentOfSales === null ? "—" : `${p.costPercentOfSales}%`} />
              <CompactTooltipRow label="Trips" value={String(p.trips)} />
            </CompactTooltipShell>
          );
        }} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {categories.map((c, i) => <Bar key={c} yAxisId="usd" dataKey={`c${i}`} name={c} stackId="cost" fill={PALETTE[i % PALETTE.length]} isAnimationActive={false} />)}
        <Line yAxisId="pct" dataKey="costPercentOfSales" name="Cost % of sales" stroke="var(--chart-muted-ink)" strokeWidth={2} dot connectNulls={false} isAnimationActive={false} />
      </ComposedChart>
    </ChartContainer>
  );
}

export type LeakageRow = { kind: string; current: number; prior: number };

/** Leakage kinds side by side, this period against the one before. Never summed. */
export function LeakageBars({ rows, currentLabel, priorLabel }: { rows: LeakageRow[]; currentLabel: string; priorLabel: string }) {
  if (rows.every((r) => r.current === 0 && r.prior === 0)) return <Empty text="No lost sales, rejections, credit notes or delivery cost in either period." />;
  const config: ChartConfig = { current: { label: currentLabel, color: "var(--chart-2)" }, prior: { label: priorLabel, color: "var(--chart-4)" } };
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: 280 }}>
      <BarChart data={rows} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
        <XAxis dataKey="kind" tick={TICK} interval={0} />
        <YAxis tick={TICK} tickFormatter={compact} width={44} />
        <Tooltip wrapperStyle={{ zIndex: 50, outline: "none" }} content={({ active, payload }: TipProps) => {
          if (!active || !payload?.length) return null;
          const r = payload[0].payload as LeakageRow | undefined;
          return r ? <CompactTooltipShell title={r.kind}><CompactTooltipRow color="var(--chart-2)" label={currentLabel} value={usd(r.current)} /><CompactTooltipRow color="var(--chart-4)" label={priorLabel} value={usd(r.prior)} /></CompactTooltipShell> : null;
        }} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Bar dataKey="current" name={currentLabel} fill="var(--color-current)" radius={4} maxBarSize={30} isAnimationActive={false} />
        <Bar dataKey="prior" name={priorLabel} fill="var(--color-prior)" radius={4} maxBarSize={30} isAnimationActive={false} />
      </BarChart>
    </ChartContainer>
  );
}

export type { WaterfallStep };

/** Sales -> delivery-adjusted -> true margin. Floating bars show each step. */
export function Waterfall({ steps }: { steps: WaterfallStep[] }) {
  if (steps.length === 0 || steps[0].value === 0) return <Empty text="No priced, costed delivery in the period to build the bridge from." />;
  const data = bridgeBars(steps);
  // A floating-bar bridge cannot cross zero in a stacked chart; when a step
  // goes below zero, show the same steps as signed bars instead.
  if (data.some((d) => d.base < 0 || (d.kind === "total" && d.value < 0))) return <SignedBars rows={data.map((d) => ({ label: d.label, value: d.value }))} valueLabel="USD" emptyText="" />;
  const config: ChartConfig = { bar: { label: "USD", color: "var(--chart-1)" } };
  return (
    <ChartContainer config={config} className="aspect-auto w-full" style={{ height: 280 }}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
        <XAxis dataKey="label" tick={TICK} interval={0} />
        <YAxis tick={TICK} tickFormatter={compact} width={44} />
        <Tooltip cursor={{ fill: "var(--muted)", opacity: 0.4 }} wrapperStyle={{ zIndex: 50, outline: "none" }} content={({ active, payload }: TipProps) => {
          if (!active || !payload?.length) return null;
          const r = payload[0].payload as (typeof data)[number] | undefined;
          return r ? <CompactTooltipShell title={r.label}><CompactTooltipRow label={r.kind === "total" ? "Amount" : "Change"} value={usd(r.value)} /></CompactTooltipShell> : null;
        }} />
        <Bar dataKey="base" stackId="w" fill="transparent" isAnimationActive={false} />
        <Bar dataKey="bar" stackId="w" radius={3} isAnimationActive={false}>
          {data.map((d, i) => <Cell key={i} fill={d.kind === "total" ? (d.value < 0 ? "var(--chart-8)" : "var(--chart-1)") : "var(--chart-2)"} />)}
        </Bar>
      </BarChart>
    </ChartContainer>
  );
}
