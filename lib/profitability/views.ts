import { Prisma } from "@prisma/client";
import { weekStart, type EconomicsResult, type TripEconomics } from "@/lib/profitability/economics";

/**
 * Milestone 17D -- chart-ready shapes for the profitability page (pure).
 * Every value is USD. Nothing here adds two different concepts together:
 * a week or a truck without a figure says so.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

/** Cost by category (the donut / stacked bar) and its share of the total. */
export function costStructure(breakdown: EconomicsResult["costBreakdown"]) {
  const map = new Map<string, Prisma.Decimal>();
  for (const b of breakdown) map.set(b.category, (map.get(b.category) ?? D(0)).plus(D(b.amount)));
  const total = [...map.values()].reduce((s, v) => s.plus(v), D(0));
  return {
    total: total.toFixed(2),
    rows: [...map.entries()]
      .map(([category, amount]) => ({ category, amount: Number(amount.toFixed(2)), percent: total.isZero() ? 0 : Number(amount.dividedBy(total).times(100).toFixed(1)) }))
      .sort((a, b) => b.amount - a.amount),
  };
}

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

/** Vehicle / driver efficiency: cost per km (trips with km and cost) and fuel L/100 km against standard. */
export function fleetEfficiency(trips: readonly TripEconomics[], keyOf: (t: TripEconomics) => { key: string; label: string }) {
  const map = new Map<string, { label: string; trips: number; km: number; costOnKm: Prisma.Decimal; kmWithCost: number; fuelTrips: number; fuelSum: number; stdSum: number; stdTrips: number; adj: Prisma.Decimal }>();
  for (const t of trips) {
    const { key, label } = keyOf(t);
    const r = map.get(key) ?? { label, trips: 0, km: 0, costOnKm: D(0), kmWithCost: 0, fuelTrips: 0, fuelSum: 0, stdSum: 0, stdTrips: 0, adj: D(0) };
    r.trips += 1;
    if (t.km) r.km += t.km;
    if (t.km && t.cost !== null) {
      r.costOnKm = r.costOnKm.plus(D(t.cost));
      r.kmWithCost += t.km;
    }
    if (t.fuelL100 !== null) {
      r.fuelTrips += 1;
      r.fuelSum += t.fuelL100;
      if (t.fuelStandardL100 !== null) {
        r.stdSum += t.fuelStandardL100;
        r.stdTrips += 1;
      }
    }
    if (t.deliveryAdjusted !== null) r.adj = r.adj.plus(D(t.deliveryAdjusted));
    map.set(key, r);
  }
  return [...map.entries()].map(([key, r]) => ({
    key,
    label: r.label,
    trips: r.trips,
    km: Math.round(r.km),
    costPerKm: r.kmWithCost > 0 ? Number(r.costOnKm.dividedBy(r.kmWithCost).toFixed(2)) : null,
    fuelL100: r.fuelTrips > 0 ? Math.round((r.fuelSum / r.fuelTrips) * 100) / 100 : null,
    fuelStandardL100: r.stdTrips > 0 && r.stdTrips === r.fuelTrips ? Math.round((r.stdSum / r.stdTrips) * 100) / 100 : null,
    fuelTripsMeasured: r.fuelTrips,
    deliveryAdjusted: Number(r.adj.toFixed(2)),
  }));
}
