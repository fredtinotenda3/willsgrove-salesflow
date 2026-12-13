import { describe, expect, it } from "vitest";
import { computeContribution, summariseContribution, type ContribLineInput, type ContribOrderInput, type ContribTripInput } from "@/lib/contribution/core";

const costed = (unitCost: string, costDate = "2026-12-01") => ({ status: "COSTED" as const, unitCost, costDate });
const line = (over: Partial<ContribLineInput> = {}): ContribLineInput => ({
  productId: "p1",
  productName: "Tomatoes",
  unit: "KG",
  quantity: "100",
  unitPrice: "2.00",
  delivered: true,
  rejectedQuantity: "0",
  disposition: { recorded: false, writtenOffQuantity: "0" },
  unitCost: costed("1.00"),
  ...over,
});
const order = (id: string, lines: ContribLineInput[], over: Partial<ContribOrderInput> = {}): ContribOrderInput => ({ orderId: id, reference: `SO-${id}`, customerId: `c-${id}`, customerName: `Customer ${id}`, currency: "USD", stopKey: `stop-${id}`, lines, ...over });
const trip = (orders: ContribOrderInput[], over: Partial<ContribTripInput> = {}): ContribTripInput => ({
  tripId: "t1",
  reference: "TRIP-1",
  status: "COMPLETED",
  date: "2026-12-10",
  allocationMethod: "PER_DROP_THEN_VALUE",
  tripCost: { total: "30", basis: "ADVANCE", breakdown: [{ label: "Fuel", amount: "30.00" }] },
  excludedCostLinesUsd: null,
  otherCostCurrencies: [],
  orders,
  ...over,
});

describe("computeContribution", () => {
  it("is TSP - TPP - trip cash for a fully costed trip, and is provisional on an advance", () => {
    const r = computeContribution([trip([order("a", [line()])])]);
    const t = r.trips[0];
    expect(t.status).toBe("COMPLETE");
    expect(t.tsp).toBe("200.00");
    expect(t.tppCosted).toBe("100.00");
    expect(t.contribution).toBe("70.00"); // 200 - 100 - 30
    expect(t.basis).toBe("PROVISIONAL");
    expect(r.orders[0].contribution).toBe("70.00");
  });

  it("is settled when the trip cost is the actual spend", () => {
    const r = computeContribution([trip([order("a", [line()])], { tripCost: { total: "25", basis: "ACTUAL", breakdown: [] } })]);
    expect(r.trips[0].basis).toBe("SETTLED");
    expect(r.trips[0].contribution).toBe("75.00");
  });

  it("the shares of the trip cost add back to the trip cost across orders", () => {
    const r = computeContribution([trip([order("a", [line()]), order("b", [line({ quantity: "50" })])])]);
    const sum = r.orders.reduce((s, o) => s + Number(o.tripShare), 0);
    expect(sum).toBeCloseTo(30, 2);
    const total = r.orders.reduce((s, o) => s + Number(o.contribution), 0);
    expect(total).toBeCloseTo(Number(r.trips[0].contribution), 2);
  });

  it("a line with no cost makes the order PARTIAL, never complete, and counts the missing lines", () => {
    const r = computeContribution([trip([order("a", [line(), line({ productName: "Kale", unitCost: { status: "COST_NOT_LOADED" } })])])]);
    const o = r.orders[0];
    expect(o.status).toBe("PARTIAL");
    expect(o.contribution).toBeNull();
    expect(o.missingCostLines).toBe(1);
    expect(o.partial?.missingCostLines).toBe(1);
    expect(o.partial?.costedLines).toBe(1);
    expect(r.trips[0].status).toBe("PARTIAL");
    expect(r.trips[0].contribution).toBeNull();
  });

  it("a cost in another unit is not used (never converted by guesswork)", () => {
    const r = computeContribution([trip([order("a", [line({ unitCost: { status: "UNIT_MISMATCH", costUnit: "BOX", lineUnit: "KG", costDate: "2026-12-01" } })])])]);
    expect(r.orders[0].status).not.toBe("COMPLETE");
    expect(r.orders[0].missingCostLines).toBe(1);
  });

  it("a trip whose every line lacks a cost has no figure at all (not a partial of nothing)", () => {
    const r = computeContribution([trip([order("a", [line({ unitCost: { status: "COST_NOT_LOADED" } })])])]);
    expect(r.trips[0].status).toBe("NOT_COMPUTED");
    expect(r.trips[0].contribution).toBeNull();
  });

  it("is NOT_COMPUTED when no trip cost is recorded", () => {
    const r = computeContribution([trip([order("a", [line()])], { tripCost: null })]);
    expect(r.trips[0].status).toBe("NOT_COMPUTED");
    expect(r.trips[0].basis).toBeNull();
    expect(r.trips[0].contribution).toBeNull();
  });

  it("a line with no price is not computed as zero", () => {
    const r = computeContribution([trip([order("a", [line({ unitPrice: null })])])]);
    expect(r.orders[0].tsp).toBeNull();
    expect(r.orders[0].status).not.toBe("COMPLETE");
  });

  it("rejected goods thrown away become a write-off at cost; resold or unrecorded goods cost nothing", () => {
    const rejected = (recorded: boolean, off: string) => line({ quantity: "90", rejectedQuantity: "10", disposition: { recorded, writtenOffQuantity: off } });
    const thrown = computeContribution([trip([order("a", [rejected(true, "10")])])]);
    expect(thrown.orders[0].writeOff).toBe("10.00"); // 10 kg x 1.00
    expect(thrown.orders[0].contribution).toBe("50.00"); // 180 - 90 - 10 - 30
    const resold = computeContribution([trip([order("a", [rejected(true, "0")])])]);
    expect(resold.orders[0].writeOff).toBe("0.00");
    expect(resold.orders[0].dispositionNotRecorded).toBe(0);
    const unrecorded = computeContribution([trip([order("a", [rejected(false, "0")])])]);
    expect(unrecorded.orders[0].writeOff).toBe("0.00");
    expect(unrecorded.orders[0].dispositionNotRecorded).toBe(1);
    expect(unrecorded.trips[0].dispositionNotRecorded).toBe(1);
  });

  it("counts non-USD orders but leaves them out; never adds currencies", () => {
    const r = computeContribution([trip([order("a", [line()]), order("z", [line()], { currency: "ZWG" })])]);
    expect(r.trips[0].excludedOrders).toBe(1);
    expect(r.orders.map((o) => o.orderId)).toEqual(["a"]);
  });

  it("reports the oldest and newest cost date used", () => {
    const r = computeContribution([trip([order("a", [line({ unitCost: costed("1", "2026-11-01") }), line({ unitCost: costed("1", "2026-12-05") })])])]);
    expect(r.trips[0].oldestCostDate).toBe("2026-11-01");
    expect(r.trips[0].newestCostDate).toBe("2026-12-05");
  });

  it("flags a loss-making order", () => {
    const r = computeContribution([trip([order("a", [line({ unitPrice: "1.05" })])])]);
    expect(Number(r.orders[0].contribution)).toBeLessThan(0);
    expect(r.orders[0].lossMaking).toBe(true);
  });
});

describe("summariseContribution", () => {
  it("adds only COMPLETE trips into the complete total; partial is kept apart", () => {
    const complete = computeContribution([trip([order("a", [line()])], { tripId: "t1" })]).trips;
    const partial = computeContribution([trip([order("b", [line(), line({ productName: "Kale", unitCost: { status: "COST_NOT_LOADED" } })])], { tripId: "t2" })]).trips;
    const s = summariseContribution([...complete, ...partial]);
    expect(s.completeTrips).toBe(1);
    expect(s.partialTrips).toBe(1);
    expect(s.completeAmount).toBe("70.00");
    expect(s.missingCostLines).toBe(1);
    expect(s.provisionalTrips).toBe(2);
  });
});
