import { Prisma } from "@prisma/client";
import { weekStart, type EconomicsResult } from "@/lib/profitability/economics";

/**
 * Milestone 17D -- chart-ready shapes for the profitability page (pure).
 * Every value is USD. Nothing here adds two different concepts together:
 * a week or a truck without a figure says so.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export type WeekPoint = { week: string; sales: number; cost: number; deliveryAdjusted: number; costPercentOfSales: number | null; trips: number; byCategory: Record<string, number> };

/** Weekly series (Monday-start) of sales, cost, delivery-adjusted and cost by category. */
export function weeklySeries(e: EconomicsResult, weeks: readonly string[]): WeekPoint[] {
  const tripWeek = new Map(e.trips.map((t) => [t.tripId, weekStart(t.date)]));
  const points = new Map<string, { sales: Prisma.Decimal; cost: Prisma.Decimal; trips: number; cat: Map<string, Prisma.Decimal> }>(weeks.map((w) => [w, { sales: D(0), cost: D(0), trips: 0, cat: new Map() }]));
  for (const t of e.trips) {
    const p = points.get(weekStart(t.date));
    if (!p) continue;
    p.trips += 1;
    if (t.cost !== null && t.deliveryAdjusted !== null) {
      p.sales = p.sales.plus(D(t.sales));
      p.cost = p.cost.plus(D(t.cost));
    }
  }
  for (const b of e.costBreakdown) {
    const p = points.get(tripWeek.get(b.tripId) ?? "");
    if (!p) continue;
    p.cat.set(b.category, (p.cat.get(b.category) ?? D(0)).plus(D(b.amount)));
  }
  return weeks.map((week) => {
    const p = points.get(week)!;
    return {
      week,
      sales: Number(p.sales.toFixed(2)),
      cost: Number(p.cost.toFixed(2)),
      deliveryAdjusted: Number(p.sales.minus(p.cost).toFixed(2)),
      costPercentOfSales: p.sales.isZero() ? null : Number(p.cost.dividedBy(p.sales).times(100).toFixed(1)),
      trips: p.trips,
      byCategory: Object.fromEntries([...p.cat.entries()].map(([k, v]) => [k, Number(v.toFixed(2))])),
    };
  });
}

/** Mondays (YYYY-MM-DD) of the `count` weeks ending with the week containing `lastDate`. */
export function weekList(lastDate: string, count: number): string[] {
  const last = weekStart(lastDate);
  const out: string[] = [];
  for (let i = count - 1; i >= 0; i -= 1) out.push(new Date(Date.parse(`${last}T00:00:00Z`) - i * 7 * 86400000).toISOString().slice(0, 10));
  return out;
}
