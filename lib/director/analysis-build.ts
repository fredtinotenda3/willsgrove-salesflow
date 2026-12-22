import "server-only";
import { directorWindow, localDate, scopeOf, type DirectorView, type DirectorWindow } from "@/lib/director/period";
import { factsFor, type WindowFacts } from "@/lib/director/day-facts";
import { customerRecency, productDeclines } from "@/lib/director/intelligence-queries";
import { loadEconomics } from "@/lib/profitability/queries";
import { loadContribution } from "@/lib/contribution/queries";
import type { TripContribution } from "@/lib/contribution/core";
import { deliveriesIn, flowEvents, flowWip, shortLines, tripStatusNow } from "@/lib/director/analysis-queries";
import { LOOKBACK_DAYS, buildCustomers, buildDeliveryOutcomes, buildFlow, buildInsights, buildRepeatShortages, buildSupply, buildTrips, withRecency, type CustomerRow, type DeliveryOutcomes, type Flow, type Insight, type ProductDecline, type RepeatShortage, type RouteRow, type Supply, type TripInput, type TripRow, type TripStatusNow } from "@/lib/director/analysis";

/**
 * Milestone 42 -- assembles Flow, Supply, Trips and routes, Customers and products and Insights for one tab. The
 * period figures reuse the facts the report already loaded (f); the insights look back 28 days ending with the period.
 */
export type DirectorAnalysis = {
  flow: Flow;
  supply: Supply;
  /** Milestone 44: the same product short for the same customer on 2+ orders over the lookback. */
  repeatShortages: RepeatShortage[];
  trips: TripRow[];
  routes: RouteRow[];
  /** Milestone 44: trips now, and how deliveries in the period went (accepted share, rejection reasons). */
  tripStatus: TripStatusNow;
  deliveries: DeliveryOutcomes;
  customers: CustomerRow[];
  /** Milestone 44, from Product intelligence (USD): products invoiced for less than in the period before. */
  productDeclines: { previousFrom: string | null; previousTo: string | null; rows: ProductDecline[] };
  insights: Insight[];
  lookback: { from: string; to: string };
  canSeeCosts: boolean;
  /** The period in words, e.g. "on Monday" or "this week". */
  scope: string;
};

type EconTrip = { tripId: string; corridorName: string | null; vehicleLabel: string; driverName: string; drops?: number; actualKm?: number | null; routedKm?: number | null };

export function tripInputs(contrib: readonly TripContribution[], econ: readonly EconTrip[]): TripInput[] {
  const meta = new Map(econ.map((t) => [t.tripId, t]));
  return contrib.map((c) => {
    const m = meta.get(c.tripId);
    return {
      tripId: c.tripId,
      reference: c.reference,
      date: c.date,
      corridor: m?.corridorName ?? null,
      vehicle: m?.vehicleLabel ?? "—",
      driver: m?.driverName ?? "—",
      drops: m?.drops ?? c.drops,
      status: c.status,
      basis: c.basis,
      tsp: c.tsp,
      tppCosted: c.tppCosted,
      tripCost: c.tripCost,
      contribution: c.contribution,
      partialAmount: c.partial?.amount ?? null,
      missingCostLines: c.missingCostLines,
      missingPriceLines: c.missingPriceLines,
      costBreakdown: c.costBreakdown,
      // Odometer distance when recorded (Actual), else the routed estimate.
      km: m?.actualKm ?? m?.routedKm ?? null,
      kmBasis: m?.actualKm != null ? "ACTUAL" : m?.routedKm != null ? "ESTIMATED" : null,
    };
  });
}

/**
 * Milestone 44 -- the evidence sections for one Director tab, built on their own so the page can stream them after
 * the brief. `now` must be the instant the brief used (report.generatedAt) so both read the same window; the period
 * facts come from the same per-render cache. Null for a period that has not started.
 */
export async function buildDirectorAnalysis(view: DirectorView, anchor: string, now: Date, includeDemo: boolean, canSeeCosts: boolean): Promise<DirectorAnalysis | null> {
  const w = directorWindow(view, anchor, now);
  if (w.future) return null;
  const f = await factsFor(w.current, includeDemo);
  return assembleAnalysis(w, f, scopeOf(view, w.partial, w.date), now, includeDemo, canSeeCosts);
}

export async function assembleAnalysis(w: DirectorWindow, f: WindowFacts, scope: string, now: Date, includeDemo: boolean, canSeeCosts: boolean): Promise<DirectorAnalysis> {
  const lookback = { from: new Date(w.current.to.getTime() - LOOKBACK_DAYS * 86_400_000), to: w.current.to, label: `the ${LOOKBACK_DAYS} days to ${w.current.label}` };
  const dateFrom = localDate(w.current.from);
  const dateTo = localDate(new Date(w.current.to.getTime() - 1));
  const [events, wip, shorts, deliveries, lbEvents, lbShorts, lbDeliveries, lbEcon, status, recency, declines] = await Promise.all([
    flowEvents(w.current, includeDemo),
    flowWip(now, includeDemo),
    shortLines(w.current, includeDemo),
    deliveriesIn(w.current, includeDemo),
    flowEvents(lookback, includeDemo),
    shortLines(lookback, includeDemo),
    deliveriesIn(lookback, includeDemo),
    canSeeCosts ? loadEconomics({ from: lookback.from, to: lookback.to, includeDemo }) : Promise.resolve(null),
    tripStatusNow(now, includeDemo),
    customerRecency(dateFrom, dateTo, includeDemo),
    productDeclines(dateFrom, dateTo, includeDemo),
  ]);

  const periodTrips = buildTrips(tripInputs(f.contribution.trips, f.trips.rows), canSeeCosts);
  let lookbackTrips: TripRow[] | null = null;
  if (lbEcon) {
    const lbContrib = await loadContribution(lbEcon.trips.map((t) => t.tripId), { withInvoices: false });
    lookbackTrips = buildTrips(tripInputs(lbContrib.trips as TripContribution[], lbEcon.trips), true).trips;
  }

  return {
    flow: buildFlow(events, wip, scope),
    supply: buildSupply({ availabilityRate: f.picking.availabilityRate, requestedValue: f.picking.requestedValue, unavailableValue: f.picking.unavailableValue, unpricedLines: f.picking.unpricedLines, byProduct: f.picking.byProduct, shortLines: shorts }),
    repeatShortages: buildRepeatShortages(lbShorts),
    trips: periodTrips.trips,
    routes: periodTrips.routes,
    tripStatus: status,
    deliveries: buildDeliveryOutcomes(deliveries),
    customers: withRecency(buildCustomers(f.invoiced.rows, deliveries, shorts), recency),
    productDeclines: declines,
    insights: buildInsights({ starts: lbEvents.filter((e) => e.stage === "to-picking"), deliveries: lbDeliveries, shortLines: lbShorts, trips: lookbackTrips, periodTrips: canSeeCosts ? periodTrips.trips : null }, canSeeCosts),
    lookback: { from: lookback.from.toISOString(), to: lookback.to.toISOString() },
    canSeeCosts,
    scope,
  };
}
