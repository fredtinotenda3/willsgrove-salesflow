import { describe, expect, it } from "vitest";
import { buildRuns, corridorOfRoute, groupRoutes, pickCorridor, runCash, suggestCrew, type PastTrip } from "@/lib/trips/auto-plan-core";
import type { RateView, RouteView } from "@/lib/trips/rates-core";

const route = (id: string, name: string, litres: string | null = "100.0"): RouteView => ({ id, name, matchTerms: [name.toLowerCase()], isActive: true, dieselLitres: litres });
const ROUTES = [route("chi", "Chinhoyi"), route("kar", "Karoi", "180.0"), route("mar", "Marondera"), route("mut", "Mutare", null)];
const past = (id: string, places: string[], over: Partial<PastTrip> = {}): PastTrip => ({ id, reference: `TRP-${id}`, date: `2026-12-${id.padStart(2, "0")}T05:00:00Z`, vehicleId: "v1", driverId: "d1", assistantId: "a1", secondAssistantId: null, corridorId: null, places, locationIds: [], ...over });
const order = (orderId: string, place: string, requestedDeliveryDate: string | null = "2026-12-28") => ({ orderId, place, requestedDeliveryDate });
const TODAY = "2026-12-28";

describe("M69 runs from compared orders", () => {
  it("puts one day's orders for one route on one run, late and undated ones today, and unknown places apart", () => {
    const runs = buildRuns([order("1", "TM CHINHOYI Main St"), order("2", "OK Chinhoyi", "2026-12-20"), order("3", "Bhola Chinhoyi", null), order("4", "TM Chinhoyi", "2026-12-30"), order("5", "Somewhere")], ROUTES, groupRoutes(ROUTES, [], []), TODAY);
    expect(runs.map((r) => [r.date, r.routeIds, r.orders.map((o) => o.orderId), r.late])).toEqual([
      ["2026-12-28", ["chi"], ["1", "2", "3"], 1],
      ["2026-12-28", [], ["5"], 0],
      ["2026-12-30", ["chi"], ["4"], 0],
    ]);
  });
  it("never puts more orders on a run than a trip takes", () => {
    const runs = buildRuns(["1", "2", "3"].map((i) => order(i, "Karoi")), ROUTES, new Map(), TODAY, 2);
    expect(runs.map((r) => r.orders.length)).toEqual([2, 1]);
    expect(new Set(runs.map((r) => r.key)).size).toBe(2);
  });
  it("learns that two routes are one run: from a corridor's name, or from two trips that carried both", () => {
    const orders = [order("1", "Chinhoyi"), order("2", "Karoi")];
    expect(buildRuns(orders, ROUTES, groupRoutes(ROUTES, [], [past("1", ["Chinhoyi", "Karoi"])]), TODAY)).toHaveLength(2); // once is not a habit
    expect(buildRuns(orders, ROUTES, groupRoutes(ROUTES, [], [past("1", ["Chinhoyi", "Karoi"]), past("2", ["Karoi", "Chinhoyi"])]), TODAY)).toHaveLength(1);
    expect(buildRuns(orders, ROUTES, groupRoutes(ROUTES, [{ id: "c", name: "Harare - Kariba", description: "via Chinhoyi and Karoi" }], []), TODAY)).toHaveLength(1);
    // Twice together, but both are usually driven alone.
    const mostlyAlone = [past("1", ["Chinhoyi", "Karoi"]), past("2", ["Chinhoyi", "Karoi"]), ...["3", "4", "5"].flatMap((i) => [past(i, ["Chinhoyi"]), past(i, ["Karoi"])])];
    expect(buildRuns(orders, ROUTES, groupRoutes(ROUTES, [], mostlyAlone), TODAY)).toHaveLength(2);
  });
  it("suggests the latest truck and crew on the route, but not a truck already in use", () => {
    const trips = [past("5", ["Chinhoyi"]), past("9", ["Chinhoyi"], { vehicleId: "v2" }), past("12", ["Marondera"], { vehicleId: "v3" })];
    expect(suggestCrew(["chi"], ROUTES, trips, new Set())).toMatchObject({ vehicleId: "v2", from: "TRP-9" });
    expect(suggestCrew(["chi"], ROUTES, trips, new Set(["v2"]))).toMatchObject({ vehicleId: "v1" });
    expect(suggestCrew([], ROUTES, trips, new Set())).toBeNull();
  });
});

describe("M69 what a run costs", () => {
  const rate = (id: string, kind: RateView["kind"], routeId: string | null, amountUsd: string): RateView => ({ id, kind, routeId, amountUsd, validFrom: "2026-01-01", validTo: null, status: "APPROVED" });
  const base = { routes: ROUTES, rates: [rate("t", "TOLLS", "chi", "8.00"), rate("m", "TEAM_MEALS", null, "35.00")], day: TODAY, fuelPrice: "2.01", allowances: new Map([["DRIVER_ALLOWANCE", "15.00"], ["ASSISTANT_ALLOWANCE", "10.00"]] as const), driverId: "d1", assistantIds: ["a1", "a2"] };
  it("our truck: fuel, tolls, meals and every allowance", () => {
    const c = runCash({ ...base, routeIds: ["chi"], hired: false });
    expect(c.lines.map((l) => [l.purpose, l.amount, l.receivedById])).toEqual([["FUEL", "201.00", "d1"], ["TOLLS", "8.00", "d1"], ["MEALS", "35.00", "d1"], ["DRIVER_ALLOWANCE", "15.00", "d1"], ["ASSISTANT_ALLOWANCE", "10.00", "a1"], ["ASSISTANT_ALLOWANCE", "10.00", "a2"]]);
    expect(c.missing).toEqual([]);
  });
  it("a hired truck: fuel and the assistants only, nothing for its driver", () => {
    expect(runCash({ ...base, routeIds: ["chi"], hired: true }).lines.map((l) => l.purpose)).toEqual(["FUEL", "ASSISTANT_ALLOWANCE", "ASSISTANT_ALLOWANCE"]);
  });
  it("names what has no rate and never counts it as zero", () => {
    const c = runCash({ ...base, routeIds: ["mut"], hired: false, fuelPrice: null });
    expect(c.lines.some((l) => l.purpose === "FUEL" || l.purpose === "TOLLS")).toBe(false);
    expect(c.missing.join(" ")).toMatch(/diesel litres.*diesel price.*toll rate for Mutare/);
    expect(runCash({ ...base, routeIds: [], hired: true }).missing[0]).toMatch(/No route matches/);
  });
});

describe("M69 the corridor", () => {
  const corridors = [{ id: "north", name: "Chinhoyi Kariba road", description: null }, { id: "east", name: "Mutare road", description: null }];
  it("follows earlier trips to the same places, then the route's name, and never guesses a tie", () => {
    const args = { places: ["Chinhoyi"], locationIds: ["L"], routes: ROUTES, corridors };
    expect(pickCorridor({ ...args, past: [past("1", [], { corridorId: "east", locationIds: ["L"] })] })).toMatchObject({ corridorId: "east" });
    expect(pickCorridor({ ...args, past: [] })).toMatchObject({ corridorId: "north" });
    expect(pickCorridor({ ...args, places: ["Karoi"], past: [past("1", [], { corridorId: "east", locationIds: ["L"] }), past("2", [], { corridorId: "north", locationIds: ["L"] })] })).toBeNull();
    expect(corridorOfRoute(ROUTES[0]!, [...corridors, { id: "x", name: "Chinhoyi town", description: null }])).toBeNull();
  });
});
