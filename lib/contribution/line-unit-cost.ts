import { Prisma } from "@prisma/client";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { BUSINESS_UTC_OFFSET_MINUTES } from "@/lib/director/period";
import type { UnitCost } from "@/lib/contribution/core";

/**
 * Which unit cost a line is valued at (pure). One rule, used by the trip
 * result, the Director report and the plan-trip estimate so they can never
 * disagree.
 *
 *   1. The latest dated product cost on or before the trip date, when it is in
 *      the line's own unit (pack-unit synonyms count as one unit; kg, g and box
 *      never match a pack). This is the locked rule.
 *   2. Otherwise the cost frozen on the order line (what was typed or fetched
 *      when the order was made, always in the line's own unit). It is dated by
 *      the day it was entered and marked ORDER_LINE so the screen can say so.
 *   3. Otherwise "cost not loaded" or "unit mismatch". Never zero, and units are
 *      never converted.
 *
 * Milestone 33: a line cost CORRECTED FROM THE BUYING COSTS BOOK (unitCostSource
 * PRICE_BOOK, written only by the audited line correction when the book's own
 * description is the same item and size as the PO line, in a unit that fits)
 * comes first. It is more specific than the catalogue cost: it is the cost of
 * exactly the item on this line, where a catalogue product can stand for a
 * different pack (e.g. "Apples Fuji 1.5Kg" catalogued per KG).
 */

/** unitCostSource of a line cost corrected from the Buying Costs book (scripts/audit-order-line-prices.ts). */
export const VERIFIED_LINE_COST_SOURCE = "PRICE_BOOK";

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export type DatedProductCost = { unitCost: Prisma.Decimal.Value; unitOfMeasure: string; effectiveFrom: Date | string };
export type FrozenLineCost = { unitCost: Prisma.Decimal.Value; enteredOn: string; source?: string | null };

/** A calendar date (YYYY-MM-DD) of an instant in Harare time, so a trip that leaves at 01:00 local still uses that local day's cost. */
export function businessDate(instant: Date): string {
  return new Date(instant.getTime() + BUSINESS_UTC_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

function dateOnly(v: Date | string): string {
  return (typeof v === "string" ? v : v.toISOString()).slice(0, 10);
}

export function pickUnitCost(args: { row: DatedProductCost | null; lineUnit: string; frozen: FrozenLineCost | null }): UnitCost {
  const { row, lineUnit, frozen } = args;
  if (frozen && frozen.source === VERIFIED_LINE_COST_SOURCE && D(frozen.unitCost).greaterThan(0)) return { status: "COSTED", unitCost: D(frozen.unitCost).toFixed(4), costDate: frozen.enteredOn, source: "ORDER_LINE" };
  if (row && costUnitMatches(row.unitOfMeasure, lineUnit)) return { status: "COSTED", unitCost: D(row.unitCost).toFixed(4), costDate: dateOnly(row.effectiveFrom), source: "PRODUCT_COST" };
  if (frozen && D(frozen.unitCost).greaterThan(0)) return { status: "COSTED", unitCost: D(frozen.unitCost).toFixed(4), costDate: frozen.enteredOn, source: "ORDER_LINE" };
  if (!row) return { status: "COST_NOT_LOADED" };
  return { status: "UNIT_MISMATCH", costUnit: row.unitOfMeasure, lineUnit, costDate: dateOnly(row.effectiveFrom) };
}
