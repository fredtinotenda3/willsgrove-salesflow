import { Prisma } from "@prisma/client";
import type { CashPositionRow } from "@/lib/trips/cash";
import type { CostBasisLabel, TripCostBasisValue, TripCostCategoryValue } from "@/lib/trips/constants";

/**
 * Milestone 17A -- what a trip cost, per currency, with its basis (pure).
 *
 * Components, never merged into one unlabelled number:
 *   tripCash   ACTUAL when the trip is settled (cash spent + company-fuel-account spend),
 *              otherwise ADVANCE (the issued advance, provisional);
 *              Milestone 33: a trip settled WITHOUT any itemised spend in a currency (no spend
 *              line, cash or fuel account) still cost the cash handed out: the issued advance
 *              less any cash returned is used, as ADVANCE (provisional), and flagged
 *              `settledWithoutSpend` so the screen asks for the actual spend. Recording the
 *              spend (a settlement correction) makes it ACTUAL. Before this, such a trip
 *              showed "no trip cost" and its contribution was never computed;
 *              MISSING when there is neither
 *   ACTUAL cost lines     entered costs not paid from the advance
 *   STANDARD cost lines   quantity x rate (e.g. km x running cost per km)
 * `total` adds the components of ONE currency; `bases` lists every basis in it
 * and `provisional` is true whenever an ADVANCE figure is part of it, or a hire stands alone.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export type TripCostLineInput = { currency: string; amount: Prisma.Decimal.Value; basis: TripCostBasisValue; category: TripCostCategoryValue; voided: boolean };

export type TripCostRow = {
  currency: string;
  tripCash: { amount: string; basis: CostBasisLabel };
  costLinesActual: string;
  costLinesStandard: string;
  total: string;
  bases: CostBasisLabel[];
  provisional: boolean;
  /** Settled, but no spend was itemised in this currency: the trip cash is the advance less returns (provisional). */
  settledWithoutSpend: boolean;
};

/** Settled with nothing itemised: no cash spend line and no fuel-account line in this currency. */
export function hasNoItemisedSpend(c: Pick<CashPositionRow, "cashSpent" | "fuelCardSpent">): boolean {
  return D(c.cashSpent).isZero() && D(c.fuelCardSpent).isZero();
}

export function computeTripCost(settled: boolean, cash: readonly CashPositionRow[], costLines: readonly TripCostLineInput[]): TripCostRow[] {
  const currencies = new Set<string>([...cash.map((c) => c.currency), ...costLines.filter((l) => !l.voided).map((l) => l.currency)]);
  return [...currencies].sort().map((currency) => {
    const c = cash.find((row) => row.currency === currency);
    let tripCash: TripCostRow["tripCash"];
    let settledWithoutSpend = false;
    const netAdvance = c ? D(c.advanceIssued).minus(D(c.cashReturned)) : D(0);
    if (settled && c && hasNoItemisedSpend(c) && netAdvance.greaterThan(0)) {
      tripCash = { amount: netAdvance.toFixed(2), basis: "ADVANCE" };
      settledWithoutSpend = true;
    } else if (settled && c) {
      tripCash = { amount: D(c.cashSpent).plus(D(c.fuelCardSpent)).toFixed(2), basis: "ACTUAL" };
    } else if (!settled && c && D(c.advanceIssued).greaterThan(0)) {
      tripCash = { amount: D(c.advanceIssued).toFixed(2), basis: "ADVANCE" };
    } else {
      tripCash = { amount: "0.00", basis: "MISSING" };
    }
    const live = costLines.filter((l) => !l.voided && l.currency === currency);
    const actual = live.filter((l) => l.basis === "ACTUAL").reduce((s, l) => s.plus(D(l.amount)), D(0));
    const standard = live.filter((l) => l.basis === "STANDARD").reduce((s, l) => s.plus(D(l.amount)), D(0));
    const bases = new Set<CostBasisLabel>();
    if (tripCash.basis !== "MISSING") bases.add(tripCash.basis);
    if (!actual.isZero()) bases.add("ACTUAL");
    if (!standard.isZero()) bases.add("STANDARD");
    if (bases.size === 0) bases.add("MISSING");
    return {
      currency,
      tripCash,
      costLinesActual: actual.toFixed(2),
      costLinesStandard: standard.toFixed(2),
      total: D(tripCash.amount).plus(actual).plus(standard).toFixed(2),
      bases: [...bases],
      // Milestone 72: a hire with no cash or spend recorded may be missing its fuel, so it is not final.
      provisional: tripCash.basis === "ADVANCE" || (tripCash.basis === "MISSING" && live.some((l) => l.category === "VEHICLE_HIRE")),
      settledWithoutSpend,
    };
  });
}

/**
 * Data completeness of a set of trips, for the badge every M17 view carries
 * ("n of m trips settled"): how many trips' cost is ACTUAL, how many only
 * ADVANCE (provisional), how many have no cost recorded at all.
 */
export function tripCostCompleteness(trips: readonly { status: string; hasIssuedAdvance: boolean; hasCostLines: boolean }[]) {
  let settled = 0;
  let provisional = 0;
  let missing = 0;
  for (const t of trips) {
    if (t.status === "CANCELLED") continue;
    if (t.status === "SETTLED") settled += 1;
    else if (t.hasIssuedAdvance || t.hasCostLines) provisional += 1;
    else missing += 1;
  }
  const total = settled + provisional + missing;
  return { total, settled, provisional, missing, complete: total > 0 && settled === total };
}
