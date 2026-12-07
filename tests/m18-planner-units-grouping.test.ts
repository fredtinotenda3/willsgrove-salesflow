import { describe, expect, it } from "vitest";
import { bearing, planRuns, splitEvenly, suggestedRunCount, sweepOrder, type PlannerDrop } from "@/lib/maps/planner";
import { isFreshProduce, produceUnitFromName, unitForProduct, canonicalUnit } from "@/lib/po-parse/units";
import { receivedDayKey, receivedGroupLabel, receivedShort, rowNumber } from "@/lib/order-grouping";

const depot = { lat: -17.8292, lng: 31.0522 };
const drop = (id: string, lat: number, lng: number): PlannerDrop => ({ id, label: id, point: { lat, lng } });

describe("route planner (sweep + nearest neighbour + 2-opt)", () => {
  // Two clusters: north-west (Chinhoyi side) and south-east (Marondera side).
  const drops = [drop("nw1", -17.36, 30.19), drop("se1", -18.19, 31.55), drop("nw2", -17.4, 30.25), drop("se2", -18.25, 31.6), drop("nw3", -17.3, 30.1), drop("se3", -18.15, 31.5)];
  it("bearing: north is 0, east is 90", () => {
    expect(bearing({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(0, 5);
    expect(bearing({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(90, 5);
  });
  it("splits evenly, never empty groups", () => {
    expect(splitEvenly([1, 2, 3, 4, 5], 2).map((g) => g.length)).toEqual([3, 2]);
    expect(splitEvenly([1, 2], 5).length).toBe(2);
    expect(splitEvenly([], 3)).toEqual([]);
  });
  it("keeps drops in the same direction together", () => {
    const runs = planRuns(depot, drops, 2, 100);
    expect(runs).toHaveLength(2);
    const groups = runs.map((r) => r.drops.map((d) => d.id.slice(0, 2)));
    for (const g of groups) expect(new Set(g).size).toBe(1);
  });
  it("is deterministic and accounts for every drop exactly once", () => {
    const a = planRuns(depot, drops, 3, 100);
    const b = planRuns(depot, [...drops].reverse(), 3, 100);
    expect(a.map((r) => r.drops.map((d) => d.id))).toEqual(b.map((r) => r.drops.map((d) => d.id)));
    expect(a.flatMap((r) => r.drops.map((d) => d.id)).sort()).toEqual(drops.map((d) => d.id).sort());
  });
  it("legs add up to the run distance (round trip)", () => {
    for (const r of planRuns(depot, drops, 2, 130)) {
      expect(r.legs).toHaveLength(r.drops.length + 1);
      expect(r.legs.reduce((s, x) => s + x, 0)).toBeCloseTo(r.km, 0);
    }
  });
  it("sweep starts after the widest gap so a cluster is not cut in two", () => {
    const order = sweepOrder(depot, drops).map((d) => d.id.slice(0, 2));
    expect(order.join("")).toMatch(/^(nwnwnwsesese|sesesenwnwnw)$/);
  });
  it("suggested run count: free vehicles, at least 1, at most the drops", () => {
    expect(suggestedRunCount(3, 10)).toBe(3);
    expect(suggestedRunCount(0, 10)).toBe(1);
    expect(suggestedRunCount(5, 2)).toBe(2);
    expect(suggestedRunCount(5, 0)).toBe(0);
  });
});

describe("order line unit for fresh produce (Willsgrove packing rules)", () => {
  const fruit = (itemName: string) => unitForProduct({ itemName, unitOfMeasure: null, category: "Fruits" });
  const veg = (itemName: string) => unitForProduct({ itemName, unitOfMeasure: null, category: "Veg" });
  it.each([
    ["Apples Fuji 1.5Kg", "PKT"],
    ["Apples G/Del 1.5 Kg", "PKT"],
    ["Apple Top Red Loose Per Kg", "KG"],
    ["Apples Local Loose Kgs", "KG"],
    ["Apples 6's", "PNT"],
    ["Apples 2's", "PNT"],
    ["Orange 6's", "PNT"],
    ["Orange 4kg", "POC"],
    ["Orange 2kg", "NET"],
    ["Apples Mixed - 500G", "PNT"],
    ["Lemon Box 15Kg", "BOX"],
  ])("fruit %s -> %s", (name, unit) => expect(fruit(name)).toBe(unit));
  it.each([
    ["Onion 2kg", "NET"],
    ["Onion 500g", "PNT"],
    ["Onions 2Kg Net", "NET"],
    ["Onion 4Kg Poc", "POC"],
    ["Baby Potatoes 10Kg", "POC"],
  ])("veg %s -> %s", (name, unit) => expect(veg(name)).toBe(unit));
  it("the SAP unit of measure always wins", () => {
    expect(unitForProduct({ itemName: "Apples Fuji 1.5Kg", unitOfMeasure: "kg", category: "Fruits" })).toBe("KG");
  });
  it("a multi-pack is left for the operator", () => {
    expect(fruit("Apples Fuji 8 X 1.5Kg Econo")).toBeNull();
  });
  it("non-produce keeps the trailing pack-size unit", () => {
    expect(unitForProduct({ itemName: "Albadoro Fusilli 500G", category: "Pastas & Starch" })).toBe("G");
    expect(unitForProduct({ itemName: "Cooking Oil 2L", category: "Oils & Vinegar" })).toBe("L");
  });
  it("produce categories and packaging words", () => {
    expect(isFreshProduce("fruits")).toBe(true);
    expect(isFreshProduce("Snacks")).toBe(false);
    expect(isFreshProduce(null)).toBe(false);
    expect(canonicalUnit("Pocket")).toBe("POC");
    expect(canonicalUnit("nets")).toBe("NET");
    expect(produceUnitFromName(null)).toBeNull();
    expect(produceUnitFromName("Pineapple")).toBeNull();
  });
});

describe("orders list: last in first, grouped by received day (Harare)", () => {
  const now = new Date("2026-12-08T10:00:00Z");
  it("an order at 00:30 Tuesday Harare belongs to Tuesday", () => {
    expect(receivedDayKey("2026-12-07T22:30:00Z")).toBe("2026-12-08");
    expect(receivedGroupLabel("2026-12-07T22:30:00Z", now)).toBe("Today · Tuesday 8 Dec 2026");
    expect(receivedGroupLabel("2026-12-07T12:00:00Z", now)).toBe("Yesterday · Monday 7 Dec 2026");
    expect(receivedGroupLabel("2026-12-01T12:00:00Z", now)).toBe("Tuesday 1 Dec 2026");
  });
  it("compact received cell", () => {
    expect(receivedShort("2026-12-08T06:05:00Z", now)).toBe("Today 08:05");
    expect(receivedShort("2026-11-30T06:05:00Z", now)).toBe("Mon 30 Nov 08:05");
  });
  it("row numbers continue across pages", () => {
    expect(rowNumber(1, 10, 0)).toBe(1);
    expect(rowNumber(3, 10, 4)).toBe(25);
  });
});
