import "server-only";
import { contributionSteps } from "@/lib/contribution/core";
import { loadContribution } from "@/lib/contribution/queries";
import { addDays, addMonths, localDate, monthStartOf, startOfLocalDay } from "@/lib/director/period";
import { weekStart } from "@/lib/profitability/economics";
import { loadEconomics } from "@/lib/profitability/queries";
import { buildResults, contributionWeeks, missingCosts, type TripFacts } from "@/lib/profitability/results";
import { costStructure, fleetEfficiency, weekList } from "@/lib/profitability/views";

/**
 * Milestone 93 -- everything the Profitability page and its Excel file show, for the trips that left in one period
 * (Harare dates, inclusive) and the equal-length period before it. One result everywhere: the contribution. Distances,
 * fuel and what trip money was spent on come from the trip economics, which use the same trip cost.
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

/** The periods people ask for, so that nobody has to type dates. */
export function profitPresets(now: Date): { label: string; from: string; to: string }[] {
  const today = localDate(now);
  const month = monthStartOf(today);
  return [
    { label: "This week", from: weekStart(today), to: today },
    { label: "4 weeks", from: addDays(today, -27), to: today },
    { label: "This month", from: month, to: today },
    { label: "Last month", from: addMonths(month, -1), to: addDays(month, -1) },
  ];
}

const WEEKS = 8;

export async function getProfitabilityReport(period: ReturnType<typeof resolveProfitPeriod>) {
  const weeks = weekList(period.to, WEEKS);
  // Two reads that do not overlap: the period, and what came before it as far back as the comparison and the weeks need.
  const back = weeks[0]! < period.priorFrom ? weeks[0]! : period.priorFrom;
  const [econ, earlier] = await Promise.all([
    loadEconomics({ from: startOfLocalDay(period.from), to: startOfLocalDay(addDays(period.to, 1)), includeDemo: false }),
    loadEconomics({ from: startOfLocalDay(back), to: startOfLocalDay(period.from), includeDemo: false }),
  ]);
  const ids = (e: typeof econ) => e.trips.map((t) => t.tripId);
  const [now, past] = await Promise.all([loadContribution(ids(econ), { withInvoices: true }), loadContribution(ids(earlier), { withInvoices: false })]);

  const facts = (e: typeof econ): TripFacts[] => e.trips.map((t) => ({ tripId: t.tripId, corridorId: t.corridorId, corridorName: t.corridorName }));
  const inPrior = new Set(past.trips.filter((t) => t.date >= period.priorFrom).map((t) => t.tripId));
  const prior = { trips: past.trips.filter((t) => inPrior.has(t.tripId)), orders: past.orders.filter((o) => inPrior.has(o.tripId)), lines: past.lines.filter((l) => inPrior.has(l.tripId)) };
  const results = buildResults(now, facts(econ));
  const resultsBefore = buildResults(prior, facts(earlier));

  // Contribution uses the order price. Where SAP invoiced another amount for the same goods, that is said, not mixed in.
  const differing = new Map<string, { orderId: string | null; difference: number }>();
  for (const { rows } of now.invoices.values()) for (const row of rows) if (row.check.status === "DIFFERS") differing.set(row.invoiceId, { orderId: row.orderId, difference: Number(row.check.difference) });

  const partial = now.trips.filter((t) => t.status === "PARTIAL");
  const settled = now.trips.filter((t) => t.basis === "SETTLED").length;
  return {
    period,
    truncated: econ.truncated || earlier.truncated,
    contribution: contributionSteps(now.trips),
    contributionBefore: contributionSteps(prior.trips),
    results,
    resultsBefore,
    tripDetails: new Map(econ.trips.map((t) => [t.tripId, { date: now.trips.find((x) => x.tripId === t.tripId)?.date ?? t.date, route: t.corridorName, vehicle: t.vehicleLabel, driver: t.driverName, drops: t.drops, km: t.km, provisional: now.trips.find((x) => x.tripId === t.tripId)?.basis === "PROVISIONAL" }])),
    partial: partial.map((t) => ({ tripId: t.tripId, reference: t.reference, date: t.date, sales: Number(t.tsp), soFar: Number(t.partial!.amount), missingLines: t.partial!.missingCostLines, lines: t.partial!.totalLines })),
    missing: missingCosts(now),
    weeks: contributionWeeks([...past.trips, ...now.trips], weeks, weekStart),
    settledTrips: settled,
    invoiceDifferences: { invoices: differing.size, total: Math.round([...differing.values()].reduce((s, d) => s + d.difference, 0) * 100) / 100, byOrder: new Map([...differing.values()].flatMap((d) => (d.orderId ? [[d.orderId, d.difference] as const] : []))) },
    excluded: { otherCurrencyOrders: econ.trips.reduce((s, t) => s + t.excludedOrders, 0), otherCostCurrencies: [...new Set(econ.trips.flatMap((t) => t.otherCostCurrencies))] },
    costStructure: costStructure(econ.costBreakdown),
    vehicles: fleetEfficiency(econ.trips, (t) => ({ key: t.vehicleId, label: t.vehicleLabel })),
    drivers: fleetEfficiency(econ.trips, (t) => ({ key: t.driverId, label: t.driverName })),
  };
}

export type ProfitabilityReport = Awaited<ReturnType<typeof getProfitabilityReport>>;
