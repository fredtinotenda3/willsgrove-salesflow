"use client";

/** Milestone 68 -- ordered against invoiced, by the day the order was taken. Data: lib/reporting/order-vs-invoice.ts. */
import { Area, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { OrderVsInvoicePoint, OrderVsInvoiceTrend } from "@/lib/reporting/order-vs-invoice";

const ORDERED = "#C2410C";
const INVOICED = "#1F7A4D";
const CONFIG: ChartConfig = { ordered: { label: "Ordered", color: ORDERED }, invoiced: { label: "Invoiced", color: INVOICED } };
const TICK = { fontSize: 11, fill: "var(--chart-muted-ink)" };
const money = (currency: string, v: number) => `${currency === "USD" ? "$" : `${currency} `}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const compact = (v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : String(v));

function Tip({ active, payload, currency }: { active?: boolean; payload?: Array<{ payload: OrderVsInvoicePoint }>; currency: string }) {
  const p = payload?.[0]?.payload;
  if (!active || !p) return null;
  const missing = Math.max(0, p.ordered - p.invoiced - p.waiting);
  const row = (label: string, value: string) => <p className="flex justify-between gap-6"><span className="text-[#5E6B63]">{label}</span><span className="font-semibold tabular-nums">{value}</span></p>;
  return (
    <div className="min-w-[220px] rounded-lg border border-gray-200 bg-white p-3 text-xs text-[#17251E] shadow-lg">
      <p className="mb-1 font-bold">{p.label}: {p.orders} order{p.orders === 1 ? "" : "s"}</p>
      {row("Ordered", money(currency, p.ordered))}
      {row("Invoiced", money(currency, p.invoiced))}
      {p.waiting > 0 ? row("Waiting for its invoice", money(currency, p.waiting)) : null}
      {missing > 0.005 ? row("Not invoiced", money(currency, missing)) : null}
      {p.unpriced > 0 ? <p className="mt-1 text-amber-900">{p.unpriced} line(s) without a price not counted</p> : null}
    </div>
  );
}

export function OrderVsInvoiceChart({ trend, height = 210 }: { trend: OrderVsInvoiceTrend; height?: number }) {
  const t = trend.totals;
  if (t.orders === 0) return <p className="py-10 text-center text-sm text-[#5E6B63]">No orders in this period.</p>;
  const missing = Math.max(0, t.ordered - t.invoiced - t.waiting);
  // One or two days are not a line yet: without dots a single day would draw nothing.
  const few = trend.points.length < 3;
  const stat = (label: string, value: string, colour?: string) => (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-[11px] font-semibold text-[#5E6B63]">{colour ? <span aria-hidden className="h-0.5 w-4 rounded" style={{ background: colour }} /> : null}{label}</dt>
      <dd className="text-sm font-bold tabular-nums text-[#17251E]">{value}</dd>
    </div>
  );
  return (
    <figure>
      <dl className="mb-2 flex flex-wrap gap-x-6 gap-y-1">
        {stat("Ordered", money(trend.currency, t.ordered), ORDERED)}
        {stat("Invoiced", money(trend.currency, t.invoiced), INVOICED)}
        {stat("Waiting for an invoice", money(trend.currency, t.waiting))}
        {stat("Not invoiced", money(trend.currency, missing))}
      </dl>
      <ChartContainer config={CONFIG} className="w-full" style={{ height }}>
        <ComposedChart data={trend.points} margin={{ top: 6, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="#E8EBE6" />
          <XAxis dataKey="label" tick={TICK} tickLine={false} axisLine={false} minTickGap={28} tickFormatter={(v: string) => v.replace("Week of ", "").replace(/ \d{4}$/, "")} />
          <YAxis tick={TICK} tickLine={false} axisLine={false} width={40} tickFormatter={compact} />
          <ChartTooltip content={<Tip currency={trend.currency} />} />
          <Area dataKey="invoiced" type="linear" stroke={INVOICED} strokeWidth={2} fill={INVOICED} fillOpacity={0.12} dot={few} isAnimationActive={false} />
          <Line dataKey="ordered" type="linear" stroke={ORDERED} strokeWidth={2} dot={few} isAnimationActive={false} />
        </ComposedChart>
      </ChartContainer>
      <figcaption className="sr-only">Ordered {money(trend.currency, t.ordered)}, invoiced {money(trend.currency, t.invoiced)} on {t.orders} orders.</figcaption>
    </figure>
  );
}
