import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { computeContribution, summariseContribution, type ContribLineInput, type ContribOrderInput, type ContribTripInput } from "@/lib/contribution/core";
import { businessDate, pickUnitCost } from "@/lib/contribution/line-unit-cost";
import { estimatePlanContribution, type PlanCandidate } from "@/lib/trips/plan-core";

const costed = (unitCost: string, costDate = "2026-12-01", source?: "PRODUCT_COST" | "ORDER_LINE") => ({ status: "COSTED" as const, unitCost, costDate, source });
const line = (over: Partial<ContribLineInput> = {}): ContribLineInput => ({ productId: "p1", productName: "Tomatoes", unit: "KG", quantity: "1", unitPrice: "10.0040", delivered: true, rejectedQuantity: "0", disposition: { recorded: false, writtenOffQuantity: "0" }, unitCost: costed("5.0000"), ...over });
const order = (id: string, lines: ContribLineInput[]): ContribOrderInput => ({ orderId: id, reference: `SO-${id}`, customerId: `c-${id}`, customerName: `Customer ${id}`, currency: "USD", stopKey: `stop-${id}`, lines });
const trip = (orders: ContribOrderInput[], over: Partial<ContribTripInput> = {}): ContribTripInput => ({ tripId: "t1", reference: "TRIP-1", status: "SETTLED", date: "2026-12-15", allocationMethod: "PER_DROP_THEN_VALUE", tripCost: { total: "0.0003", basis: "ACTUAL", breakdown: [] }, excludedCostLinesUsd: null, otherCostCurrencies: [], orders, ...over });

describe("trip contribution is rounded once, from exact figures", () => {
  it("never drifts a cent from the sum of already-rounded invoice figures", () => {
    // Each order is worth 5.0039 (rounds to 5.00); together 15.0117 (rounds to 15.01). Summing the rounded rows would say 15.00.
    const r = computeContribution([trip([order("a", [line()]), order("b", [line()]), order("c", [line()])])]);
    expect(r.orders.map((o) => o.contribution)).toEqual(["5.00", "5.00", "5.00"]);
    expect(r.trips[0].status).toBe("COMPLETE");
    expect(r.trips[0].contribution).toBe("15.01");
  });
  it("a partial trip's amount is also summed from exact figures", () => {
    const r = computeContribution([trip([order("a", [line()]), order("b", [line()]), order("c", [line(), line({ productName: "Kale", unitCost: { status: "COST_NOT_LOADED" } })])])]);
    expect(r.trips[0].status).toBe("PARTIAL");
    expect(r.trips[0].contribution).toBeNull();
    expect(r.trips[0].partial).not.toBeNull();
  });
});

describe("settlement that does not balance is reported beside the figure", () => {
  const base = [order("a", [line()])];
  it("flags a settled trip whose advance is not fully accounted for (e.g. 20.00 of allowance never entered)", () => {
    const r = computeContribution([trip(base, { settlementUnaccountedUsd: "20.00" })]);
    expect(r.trips[0].unaccountedUsd).toBe("20.00");
    expect(summariseContribution(r.trips).unaccountedTrips).toBe(1);
  });
  it("flags an overspend as a negative amount", () => {
    expect(computeContribution([trip(base, { settlementUnaccountedUsd: "-5.00" })]).trips[0].unaccountedUsd).toBe("-5.00");
  });
  it("is silent when balanced, absent, or the trip is only provisional", () => {
    expect(computeContribution([trip(base, { settlementUnaccountedUsd: "0.00" })]).trips[0].unaccountedUsd).toBeNull();
    expect(computeContribution([trip(base)]).trips[0].unaccountedUsd).toBeNull();
    expect(computeContribution([trip(base, { tripCost: { total: "30", basis: "ADVANCE", breakdown: [] }, settlementUnaccountedUsd: "20.00" })]).trips[0].unaccountedUsd).toBeNull();
  });
  it("does not change the contribution figure itself", () => {
    const a = computeContribution([trip(base)]).trips[0].contribution;
    const b = computeContribution([trip(base, { settlementUnaccountedUsd: "20.00" })]).trips[0].contribution;
    expect(b).toBe(a);
  });
});

describe("costs taken from the order line are counted and dated", () => {
  it("counts lines costed from the order line and keeps their date", () => {
    const r = computeContribution([trip([order("a", [line({ unitCost: costed("5.0000", "2026-12-14", "ORDER_LINE") }), line()])])]);
    expect(r.orders[0].orderCostLines).toBe(1);
    expect(r.trips[0].orderCostLines).toBe(1);
    expect(r.trips[0].oldestCostDate).toBe("2026-12-01");
    expect(r.trips[0].newestCostDate).toBe("2026-12-14");
  });
});

describe("pickUnitCost: one rule for the trip result, the Director and the plan screen", () => {
  const row = (unitOfMeasure: string, unitCost = "2.5") => ({ unitCost, unitOfMeasure, effectiveFrom: "2026-12-10" });
  const frozen = { unitCost: "3.1", enteredOn: "2026-12-14" };
  it("uses the dated product cost when it is in the line's unit", () => {
    expect(pickUnitCost({ row: row("KG"), lineUnit: "KG", frozen })).toEqual({ status: "COSTED", unitCost: "2.5000", costDate: "2026-12-10", source: "PRODUCT_COST" });
  });
  it("treats pack-unit synonyms as one unit but never a pack as kg", () => {
    expect(pickUnitCost({ row: row("PNT"), lineUnit: "EA", frozen: null }).status).toBe("COSTED");
    expect(pickUnitCost({ row: row("KG"), lineUnit: "EA", frozen: null }).status).toBe("UNIT_MISMATCH");
  });
  it("falls back to the order line's own cost, dated the day it was entered", () => {
    expect(pickUnitCost({ row: row("KG"), lineUnit: "EA", frozen })).toEqual({ status: "COSTED", unitCost: "3.1000", costDate: "2026-12-14", source: "ORDER_LINE" });
    expect(pickUnitCost({ row: null, lineUnit: "EA", frozen }).status).toBe("COSTED");
  });
  it("never reads a missing or zero cost as zero", () => {
    expect(pickUnitCost({ row: null, lineUnit: "EA", frozen: null }).status).toBe("COST_NOT_LOADED");
    expect(pickUnitCost({ row: null, lineUnit: "EA", frozen: { unitCost: "0", enteredOn: "2026-12-14" } }).status).toBe("COST_NOT_LOADED");
  });
  it("uses the Harare calendar day (UTC+2) for the trip date", () => {
    expect(businessDate(new Date("2026-12-14T23:30:00Z"))).toBe("2026-12-15");
    expect(businessDate(new Date("2026-12-15T21:59:00Z"))).toBe("2026-12-15");
    expect(businessDate(new Date("2026-12-15T22:00:00Z"))).toBe("2026-12-16");
  });
});

describe("plan-trip estimate", () => {
  const cand = (over: Partial<PlanCandidate> = {}): PlanCandidate => ({ orderId: "o", customerId: "c", customerLocationId: null, deliveryAddress: null, currency: "USD", value: "1000.00", goodsCost: "600.00", costMissingLines: 0, ...over });
  it("is sales - goods cost - cash given, labelled as an estimate input set", () => {
    expect(estimatePlanContribution([cand(), cand({ orderId: "p", value: "500.00", goodsCost: "300.00" })], "200.00")).toEqual({ status: "ESTIMATE", sales: "1500.00", goodsCost: "900.00", cash: "200.00", contribution: "400.00" });
  });
  it("is not shown when any price, cost or the cash is missing (never read as zero)", () => {
    expect(estimatePlanContribution([cand({ value: null })], "200").status).toBe("NOT_SHOWN");
    expect(estimatePlanContribution([cand({ goodsCost: null })], "200").status).toBe("NOT_SHOWN");
    expect(estimatePlanContribution([cand({ costMissingLines: 2 })], "200").status).toBe("NOT_SHOWN");
    expect(estimatePlanContribution([cand()], null).status).toBe("NOT_SHOWN");
    expect(estimatePlanContribution([cand()], "0").status).toBe("NOT_SHOWN");
    expect(estimatePlanContribution([], "200").status).toBe("NOT_SHOWN");
  });
  it("never mixes currencies", () => {
    expect(estimatePlanContribution([cand(), cand({ currency: "ZWG" })], "200").status).toBe("NOT_SHOWN");
  });
});

describe("wording and safety guards", () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(ts|tsx)$/.test(name)) out.push(p);
    }
    return out;
  }
  it('the app never calls the contribution "net profit"', () => {
    const hits = [...walk("app"), ...walk("lib")].filter((f) => /net profit/i.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
  it("the plan screen only receives purchase costs for users with the prices permission", () => {
    const page = readFileSync("app/trips/plan/page.tsx", "utf8");
    expect(page).toMatch(/hasPricePermission/);
    expect(page).toMatch(/listPlannableOrders\(false, canSeeCosts\)/);
    const lib = readFileSync("lib/trips/plan.ts", "utf8");
    expect(lib).toMatch(/!withCosts \? \[\]/);
  });
  it("the profitability report shows the one contribution and no second profit figure (M91)", () => {
    const page = readFileSync("app/reports/profitability/page.tsx", "utf8");
    expect(page).toMatch(/r\.contribution\b/);
    expect(page).not.toMatch(/true margin|sales less trip cost/i);
  });
});
