"use client";

import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceDot, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { ShortagePoint, ShortProduct } from "@/lib/lost-sales/shortage-report";
import { moneyText } from "@/lib/lost-sales/shortage-text";

/** Milestone 90 -- supplied is the quiet colour, lost the loud one: the page is about the red part. */
const LOST = "#B42318";
const SUPPLIED = "#AFC7B7";
const TICK = { fontSize: 11, fill: "#5E6B63" };
const compact = (currency: string) => (v: number) => `${currency === "USD" ? "$" : ""}${v.toLocaleString("en-GB", { notation: "compact", maximumFractionDigits: 1 })}`;

function Tip({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div className="min-w-[190px] rounded-lg border border-[#D9DED9] bg-white p-3 text-xs text-[#17251E] shadow-lg">
      <p className="mb-1.5 font-bold">{title}</p>
      {rows.map(([k, v]) => <p key={k} className="flex justify-between gap-4"><span className="text-[#5E6B63]">{k}</span><span className="font-semibold tabular-nums">{v}</span></p>)}
    </div>
  );
}

const TIME: ChartConfig = { supplied: { label: "Supplied", color: SUPPLIED }, lost: { label: "Not supplied", color: LOST } };

/** What was asked for, split into supplied and not supplied, by the day the order was taken. */
export function OverTime({ points, currency }: { points: ShortagePoint[]; currency: string }) {
  return (
    <figure>
      <figcaption className="mb-3 flex gap-5 text-xs text-[#26352D]">
        {(["lost", "supplied"] as const).map((k) => <span key={k} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: TIME[k]!.color }} aria-hidden />{TIME[k]!.label}</span>)}
      </figcaption>
      <ChartContainer config={TIME} className="aspect-auto h-64 w-full">
        <BarChart data={points} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="#EEF1EE" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={TICK} minTickGap={20} tickFormatter={(v: string) => v.replace(/^(\d\d \w{3}) \d{4}$/, "$1")} />
          <YAxis tickLine={false} axisLine={false} tick={TICK} width={52} tickFormatter={compact(currency)} />
          <ChartTooltip
            cursor={{ fill: "#F1F4F1" }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const p = payload?.[0]?.payload as ShortagePoint | undefined;
              if (!active || !p) return null;
              return <Tip title={p.label} rows={p.orders === 0 ? [["Orders compared", "none"]] : [["Asked for", moneyText(currency, p.asked)], ["Supplied", moneyText(currency, p.supplied)], ["Not supplied", `${moneyText(currency, p.lost)}${p.lostPercent === null ? "" : ` (${p.lostPercent}%)`}`], ["Orders", String(p.orders)]]} />;
            }}
          />
          <Bar dataKey="lost" stackId="a" fill={LOST} maxBarSize={36} isAnimationActive={false} />
          <Bar dataKey="supplied" stackId="a" fill={SUPPLIED} radius={[4, 4, 0, 0]} maxBarSize={36} stroke="#fff" strokeWidth={1} isAnimationActive={false} />
        </BarChart>
      </ChartContainer>
    </figure>
  );
}

/** How quickly the costliest products add up to the whole loss. The steeper it starts, the fewer products need fixing. */
export function Concentration({ products, half }: { products: ShortProduct[]; half: number }) {
  const data = [{ rank: 0, running: 0, product: "" }, ...products.map((p, i) => ({ rank: i + 1, running: p.running, product: p.product }))];
  return (
    <ChartContainer config={{ running: { label: "Share of the loss", color: LOST } }} className="aspect-auto h-56 w-full">
      <AreaChart data={data} margin={{ top: 12, right: 12, left: 0, bottom: 16 }} accessibilityLayer>
        <CartesianGrid vertical={false} stroke="#EEF1EE" />
        <XAxis dataKey="rank" type="number" domain={[0, products.length]} allowDecimals={false} tickLine={false} axisLine={false} tick={TICK} label={{ value: "Products, costliest first", position: "insideBottom", offset: -10, style: { fontSize: 11, fill: "#5E6B63" } }} />
        <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickLine={false} axisLine={false} tick={TICK} width={40} tickFormatter={(v: number) => `${v}%`} />
        <ChartTooltip
          isAnimationActive={false}
          content={({ active, payload }) => {
            const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
            if (!active || !p || p.rank === 0) return null;
            return <Tip title={`${p.rank}. ${p.product}`} rows={[["Loss up to here", `${p.running}%`]]} />;
          }}
        />
        <Area dataKey="running" type="linear" stroke={LOST} strokeWidth={2} fill={LOST} fillOpacity={0.1} isAnimationActive={false} />
        <ReferenceDot x={half} y={products[half - 1]?.running ?? 0} r={5} fill={LOST} stroke="#fff" strokeWidth={2} />
      </AreaChart>
    </ChartContainer>
  );
}
