import { describe, expect, it } from "vitest";
import { allowanceDefaultsSchema, locationDefaultSchema, suggestCash, type AllowancePurpose, type PlaceDefault } from "@/lib/trips/defaults-core";

const place = (id: string, tolls: string | null, km: string | null = null): PlaceDefault => ({ customerLocationId: id, label: `Place ${id}`, distanceFromDepotKm: km, tollsUsd: tolls });
const defaults = (...p: PlaceDefault[]) => new Map(p.map((x) => [x.customerLocationId, x]));
const allowances = (d?: string, a?: string) => new Map<AllowancePurpose, string>([...(d ? [["DRIVER_ALLOWANCE", d] as const] : []), ...(a ? [["ASSISTANT_ALLOWANCE", a] as const] : [])]);

describe("suggestCash", () => {
  it("adds the tolls of each distinct place once, however many orders go there", () => {
    const s = suggestCash([{ customerLocationId: "l1", label: "A" }, { customerLocationId: "l1", label: "A" }, { customerLocationId: "l2", label: "B" }], defaults(place("l1", "12.50"), place("l2", "7")), allowances("10", "5"));
    expect(s.tolls).toBe("19.50");
    expect(s.tollBreakdown).toHaveLength(2);
    expect(s.allowances).toEqual([{ purpose: "DRIVER_ALLOWANCE", amount: "10.00" }, { purpose: "ASSISTANT_ALLOWANCE", amount: "5.00" }]);
  });
  it("a place with no toll default is listed as missing, never treated as free", () => {
    const s = suggestCash([{ customerLocationId: "l1", label: "A" }, { customerLocationId: "l3", label: "C" }, { customerLocationId: null, label: "No saved place" }], defaults(place("l1", "4")), allowances());
    expect(s.tolls).toBe("4.00");
    expect(s.placesWithoutToll).toEqual(["C", "No saved place"]);
    expect(s.allowances).toEqual([]);
  });
  it("no toll default anywhere means no toll suggestion (null, not 0)", () => {
    expect(suggestCash([{ customerLocationId: "l1", label: "A" }], defaults(), allowances("3")).tolls).toBeNull();
  });
  it("reports known distances and the places without one", () => {
    const s = suggestCash([{ customerLocationId: "l1", label: "A" }, { customerLocationId: "l2", label: "B" }], defaults(place("l1", null, "120.5")), allowances());
    expect(s.distanceKnown).toEqual([{ label: "A", km: "120.50" }]);
    expect(s.placesWithoutDistance).toEqual(["B"]);
  });
});

describe("default schemas", () => {
  it("accept numbers with up to two decimals, or empty to clear", () => {
    expect(locationDefaultSchema.safeParse({ distanceFromDepotKm: "120.5", tollsUsd: "" }).success).toBe(true);
    expect(allowanceDefaultsSchema.safeParse({ DRIVER_ALLOWANCE: "10", ASSISTANT_ALLOWANCE: "" }).success).toBe(true);
  });
  it("refuse negatives, text and too many decimals", () => {
    expect(locationDefaultSchema.safeParse({ tollsUsd: "-1" }).success).toBe(false);
    expect(locationDefaultSchema.safeParse({ distanceFromDepotKm: "abc" }).success).toBe(false);
    expect(allowanceDefaultsSchema.safeParse({ DRIVER_ALLOWANCE: "1.234" }).success).toBe(false);
  });
});
