import "server-only";
import type { DirectorWindow } from "@/lib/director/period";
import type { WindowFacts } from "@/lib/director/day-facts";
import { loadEconomics } from "@/lib/profitability/queries";
import { loadContribution } from "@/lib/contribution/queries";
import type { TripContribution } from "@/lib/contribution/core";
import { deliveriesIn, flowEvents, flowWip, shortLines } from "@/lib/director/analysis-queries";
import { LOOKBACK_DAYS, buildCustomers, buildFlow, buildInsights, buildSupply, buildTrips, type CustomerRow, type Flow, type Insight, type RouteRow, type Supply, type TripInput, type TripRow } from "@/lib/director/analysis";

/**
 * Milestone 42 -- assembles Flow, Supply, Trips and routes, Customers and products and Insights for one tab. The
 * period figures reuse the facts the report already loaded (f); the insights look back 28 days ending with the period.
 */
export type DirectorAnalysis = {
  flow: Flow;
  supply: Supply;
  trips: TripRow[];
  routes: RouteRow[];
  customers: CustomerRow[];
  insights: Insight[];
  lookback: { from: string; to: string };
  canSeeCosts: boolean;
  /** The period in words, e.g. "on Monday" or "this week". */
  scope: string;
};

type EconTrip = { tripId: string; corridorName: string | null; vehicleLabel: string; driverName: string; drops: number };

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
    };
  });
}

export async function assembleAnalysis(w: DirectorWindow, f: WindowFacts, scope: string, now: Date, includeDemo: boolean, canSeeCosts: boolean): Promise<DirectorAnalysis> {
  const lookback = { from: new Date(w.current.to.getTime() - LOOKBACK_DAYS * 86_400_000), to: w.current.to, label: `the ${LOOKBACK_DAYS} days to ${w.current.label}` };
  const [events, wip, shorts, deliveries, lbEvents, lbShorts, lbDeliveries, lbEcon] = await Promise.all([
    flowEvents(w.current, includeDemo),
    flowWip(now, includeDemo),
    shortLines(w.current, includeDemo),
    deliveriesIn(w.current, includeDemo),
    flowEvents(lookback, includeDemo),
    shortLines(lookback, includeDemo),
    deliveriesIn(lookback, includeDemo),
    canSeeCosts ? loadEconomics({ from: lookback.from, to: lookback.to, includeDemo }) : Promise.resolve(null),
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
    trips: periodTrips.trips,
    routes: periodTrips.routes,
    customers: buildCustomers(f.invoiced.rows, deliveries, shorts),
    insights: buildInsights({ approvals: lbEvents.filter((e) => e.stage === "approval"), deliveries: lbDeliveries, shortLines: lbShorts, trips: lookbackTrips }, canSeeCosts),
    lookback: { from: lookback.from.toISOString(), to: lookback.to.toISOString() },
    canSeeCosts,
    scope,
  };
}
