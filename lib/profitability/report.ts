import "server-only";
import { contributionSteps } from "@/lib/contribution/core";
import { loadContribution } from "@/lib/contribution/queries";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { loadEconomics } from "@/lib/profitability/queries";
import { loadLeakage } from "@/lib/profitability/leakage";
import { listUnsettledAdvances } from "@/lib/trips/queries";
import { groupLinesByProduct, groupOrders, waterfallTotals } from "@/lib/profitability/economics";
import { costStructure, fleetEfficiency, minimumOrderInsight, productCorridorHeatmap, weekList, weeklySeries } from "@/lib/profitability/views";
import { addDays, localDate, startOfLocalDay } from "@/lib/director/period";

/**
 * Milestone 17D -- everything the profitability page shows, for one period
 * (business-local dates, inclusive) and the equal-length period before it.
 * Callers MUST have passed requireManagementReportAccess.
 */

const MAX_DAYS = 366;

export function resolveProfitPeriod(fromRaw: string | undefined, toRaw: string | undefined, now: Date) {
  const today = localDate(now);
  const valid = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
  let to = valid(toRaw) && toRaw <= today ? toRaw : today;
  let from = valid(fromRaw) ? fromRaw : addDays(to, -27);
  if (from > to) [from, to] = [to, from];
  if ((Date.parse(to) - Date.parse(from)) / 86400000 + 1 > MAX_DAYS) from = addDays(to, -(MAX_DAYS - 1));
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
  return { from, to, days, priorFrom: addDays(from, -days), priorTo: addDays(from, -1) };
}

export async function getProfitabilityReport(period: ReturnType<typeof resolveProfitPeriod>) {
  const range = (a: string, b: string) => ({ from: startOfLocalDay(a), to: startOfLocalDay(addDays(b, 1)), includeDemo: false });
  const weeks = weekList(period.to, 8);
  const [econ, prior, series, leakage, leakagePrior, unsettled] = await Promise.all([
    loadEconomics(range(period.from, period.to)),
    loadEconomics(range(period.priorFrom, period.priorTo)),
    loadEconomics(range(weeks[0], period.to)),
    loadLeakage(range(period.from, period.to)),
    loadLeakage(range(period.priorFrom, period.priorTo)),
    listUnsettledAdvances(false),
  ]);

  // M91: the one profit figure: the same contribution as the trip page and the Director's brief.
  const [contribution, contributionBefore] = await Promise.all([econ, prior].map(async (e) => contributionSteps((await loadContribution(e.trips.map((t) => t.tripId), { withInvoices: false })).trips)));

  const tripById = new Map(econ.trips.map((t) => [t.tripId, t]));
  const w = waterfallTotals(econ.orders);
  const wp = waterfallTotals(prior.orders);
  const tripCost = econ.trips.reduce((s, t) => s.plus(t.cost ?? 0), new Prisma.Decimal(0));
  const rejected = econ.orders.reduce((s, o) => s.plus(o.rejectedValue), new Prisma.Decimal(0));

  const driverUnsettled = new Map<string, { driver: string; trips: number; usd: Prisma.Decimal; overdue: number }>();
  for (const r of unsettled.rows) {
    const e = driverUnsettled.get(r.driverName) ?? { driver: r.driverName, trips: 0, usd: new Prisma.Decimal(0), overdue: 0 };
    e.trips += 1;
    if (r.overdue) e.overdue += 1;
    for (const i of r.issued) if (i.currency === "USD") e.usd = e.usd.plus(i.amount);
    driverUnsettled.set(r.driverName, e);
  }

  // Delivery density: delivered orders by pinned customer location.
  const orderIds = econ.orders.map((o) => o.orderId);
  const located = orderIds.length ? await prisma.customerOrder.findMany({ where: { id: { in: orderIds }, customerLocation: { latitude: { not: null } } }, select: { id: true, customerLocation: { select: { id: true, label: true, latitude: true, longitude: true, customer: { select: { name: true } } } } } }) : [];
  const locOf = new Map(located.map((o) => [o.id, o.customerLocation!]));
  const density = new Map<string, { id: string; lat: number; lng: number; label: string; deliveries: number; sales: Prisma.Decimal; adj: Prisma.Decimal; withCost: boolean }>();
  for (const o of econ.orders) {
    const loc = locOf.get(o.orderId);
    if (!loc || o.sales === null) continue;
    const d = density.get(loc.id) ?? { id: loc.id, lat: Number(loc.latitude), lng: Number(loc.longitude), label: `${loc.customer.name} -- ${loc.label}`, deliveries: 0, sales: new Prisma.Decimal(0), adj: new Prisma.Decimal(0), withCost: true };
    d.deliveries += 1;
    d.sales = d.sales.plus(o.sales);
    if (o.deliveryAdjusted === null) d.withCost = false;
    else d.adj = d.adj.plus(o.deliveryAdjusted);
    density.set(loc.id, d);
  }

  const settled = econ.trips.filter((t) => t.costBases.includes("ACTUAL") && !t.provisional).length;
  const noCost = econ.trips.filter((t) => t.cost === null).length;

  return {
    period,
    truncated: econ.truncated,
    completeness: {
      trips: { total: econ.trips.length, settled, provisional: econ.trips.length - settled - noCost, missing: noCost },
      orders: { total: w.includedOrders, costed: w.costedOrders },
      excluded: { otherCurrencyOrders: econ.trips.reduce((s, t) => s + t.excludedOrders, 0), missingPriceOrders: econ.trips.reduce((s, t) => s + t.missingPriceOrders, 0), otherCostCurrencies: [...new Set(econ.trips.flatMap((t) => t.otherCostCurrencies))] },
    },
    contribution: contribution!,
    contributionBefore: contributionBefore!,
    waterfall: w,
    priorWaterfall: wp,
    tripCost: tripCost.toFixed(2),
    orders: econ.orders.filter((o) => o.sales !== null && o.allocatedCost !== null).map((o) => ({ reference: o.reference, customer: o.customerName, sales: Number(o.sales), cost: Number(o.allocatedCost), deliveryAdjusted: Number(o.deliveryAdjusted), trueMargin: o.trueMargin === null ? null : Number(o.trueMargin), loss: o.lossOnDelivery, basis: o.valueBasis, trip: tripById.get(o.tripId)?.reference ?? "" })),
    trips: econ.trips,
    corridors: groupOrders(econ.orders, (o) => { const t = tripById.get(o.tripId)!; return { key: t.corridorId ?? "none", label: t.corridorName ?? "No corridor set" }; }),
    corridorKm: fleetEfficiency(econ.trips, (t) => ({ key: t.corridorId ?? "none", label: t.corridorName ?? "No corridor set" })),
    customers: groupOrders(econ.orders, (o) => ({ key: o.customerId, label: o.customerName })),
    products: groupLinesByProduct(econ.lines),
    heatmap: productCorridorHeatmap(econ.lines, econ.trips, 10),
    minimumOrder: minimumOrderInsight(econ),
    vehicles: fleetEfficiency(econ.trips, (t) => ({ key: t.vehicleId, label: t.vehicleLabel })),
    drivers: fleetEfficiency(econ.trips, (t) => ({ key: t.driverId, label: t.driverName })),
    driverUnsettled: [...driverUnsettled.values()].map((d) => ({ driver: d.driver, trips: d.trips, usd: d.usd.toFixed(2), overdue: d.overdue })).sort((a, b) => Number(b.usd) - Number(a.usd)),
    density: [...density.values()].map((d) => ({ id: d.id, lat: d.lat, lng: d.lng, label: d.label, deliveries: d.deliveries, sales: Number(d.sales.toFixed(2)), deliveryAdjusted: Number(d.adj.toFixed(2)), marginPercent: d.withCost && !d.sales.isZero() ? Number(d.adj.dividedBy(d.sales).times(100).toFixed(1)) : null })),
    unlocatedOrders: econ.orders.filter((o) => o.sales !== null && !locOf.has(o.orderId)).length,
    costStructure: costStructure(econ.costBreakdown),
    series: weeklySeries(series, weeks),
    leakage: {
      current: { confirmedLost: leakage.lost.confirmed.value, awaitingDecision: leakage.lost.awaiting.value, rejectedAtDelivery: rejected.toFixed(2), creditNotes: leakage.creditNotes.usd, deliveryCost: tripCost.toFixed(2) },
      prior: { confirmedLost: leakagePrior.lost.confirmed.value, awaitingDecision: leakagePrior.lost.awaiting.value, rejectedAtDelivery: prior.orders.reduce((s, o) => s.plus(o.rejectedValue), new Prisma.Decimal(0)).toFixed(2), creditNotes: leakagePrior.creditNotes.usd, deliveryCost: prior.trips.reduce((s, t) => s.plus(t.cost ?? 0), new Prisma.Decimal(0)).toFixed(2) },
      unpriced: { confirmed: leakage.lost.confirmed.unpriced, awaiting: leakage.lost.awaiting.unpriced, creditNotesOther: leakage.creditNotes.otherCurrencyCount },
    },
  };
}

export type ProfitabilityReport = Awaited<ReturnType<typeof getProfitabilityReport>>;
