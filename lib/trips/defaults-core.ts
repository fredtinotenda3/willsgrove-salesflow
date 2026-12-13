import { Prisma } from "@prisma/client";
import { z } from "zod";

/**
 * Milestone 19 -- trip planning defaults. Pure rules, no database.
 *
 * Distances and tolls are set once per delivery place (from the default
 * depot) and edited later; the driver and assistant allowances are set once
 * per trip. They only ever SUGGEST cash on Plan trip: the person confirms or
 * overrides every amount. Fuel is the most variable cost and is never
 * suggested; it is entered per trip.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const money = z.string().trim().regex(/^\d{1,10}(\.\d{1,2})?$/, "Use a number with up to 2 decimals, e.g. 12 or 12.50.");
const optionalMoney = z.union([money, z.literal("")]).optional();

export const locationDefaultSchema = z.object({
  distanceFromDepotKm: optionalMoney,
  tollsUsd: optionalMoney,
  note: z.string().trim().max(500).optional(),
});
export type LocationDefaultInput = z.infer<typeof locationDefaultSchema>;

export const ALLOWANCE_PURPOSES = ["DRIVER_ALLOWANCE", "ASSISTANT_ALLOWANCE"] as const;
export type AllowancePurpose = (typeof ALLOWANCE_PURPOSES)[number];

export const allowanceDefaultsSchema = z.object({
  DRIVER_ALLOWANCE: optionalMoney,
  ASSISTANT_ALLOWANCE: optionalMoney,
});
export type AllowanceDefaultsInput = z.infer<typeof allowanceDefaultsSchema>;

export type PlaceDefault = { customerLocationId: string; label: string; distanceFromDepotKm: string | null; tollsUsd: string | null };
export type SelectedPlace = { customerLocationId: string | null; label: string };

export type CashSuggestion = {
  /** Sum of the usual tolls of the distinct places on the trip; null when no place has a toll default. */
  tolls: string | null;
  tollBreakdown: { label: string; amount: string }[];
  /** Places on the trip with no toll default (or no saved place at all): their tolls are NOT in the suggestion. */
  placesWithoutToll: string[];
  allowances: { purpose: AllowancePurpose; amount: string }[];
  distanceKnown: { label: string; km: string }[];
  placesWithoutDistance: string[];
};

/**
 * Suggested cash for the chosen drops. Each distinct delivery place counts
 * once, however many orders go there. Tolls are added place by place, so two
 * places on the same road are counted twice: the screen shows the breakdown
 * and the person can override the total. Never zero-fills: a place with no
 * default is listed as missing, not treated as free.
 */
export function suggestCash(places: readonly SelectedPlace[], placeDefaults: ReadonlyMap<string, PlaceDefault>, allowanceDefaults: ReadonlyMap<AllowancePurpose, string>): CashSuggestion {
  const seen = new Set<string>();
  const distinct: SelectedPlace[] = [];
  for (const p of places) {
    const key = p.customerLocationId ?? `label:${p.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push(p);
  }
  let tolls = D(0);
  let anyToll = false;
  const tollBreakdown: CashSuggestion["tollBreakdown"] = [];
  const placesWithoutToll: string[] = [];
  const distanceKnown: CashSuggestion["distanceKnown"] = [];
  const placesWithoutDistance: string[] = [];
  for (const p of distinct) {
    const d = p.customerLocationId ? placeDefaults.get(p.customerLocationId) : undefined;
    if (d?.tollsUsd != null) {
      anyToll = true;
      tolls = tolls.plus(D(d.tollsUsd));
      tollBreakdown.push({ label: p.label, amount: D(d.tollsUsd).toFixed(2) });
    } else placesWithoutToll.push(p.label);
    if (d?.distanceFromDepotKm != null) distanceKnown.push({ label: p.label, km: D(d.distanceFromDepotKm).toFixed(2) });
    else placesWithoutDistance.push(p.label);
  }
  const allowances = ALLOWANCE_PURPOSES.flatMap((purpose) => {
    const v = allowanceDefaults.get(purpose);
    return v === undefined ? [] : [{ purpose, amount: D(v).toFixed(2) }];
  });
  return { tolls: anyToll ? tolls.toFixed(2) : null, tollBreakdown, placesWithoutToll, allowances, distanceKnown, placesWithoutDistance };
}
