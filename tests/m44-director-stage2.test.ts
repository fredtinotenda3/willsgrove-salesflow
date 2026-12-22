import { describe, it, expect } from "vitest";
import { INSIGHT_RULES, MIN_TRIP_COST_SAMPLE, buildDeliveryOutcomes, buildInsights, buildRepeatShortages, buildSupply, buildTrips, withRecency, buildCustomers, type DeliveryIn, type ShortLine, type TripInput } from "@/lib/director/analysis";
import { scopeOf } from "@/lib/director/period";
import { fixtureBriefing } from "@/lib/director/fixture";

/**
 * Milestone 44 (redesign Stage 2): supply quantities and repeat shortages, delivery outcomes and reasons, cost per drop
 * and per km with honest bases, intelligence reuse, insight impact / why / consider, and the abnormal-trip-cost rule.
 */

const line = (p: Partial<ShortLine>): ShortLine => ({ orderId: "o1", reference: "ORD-1", customer: "Alpha", product: "Cabbage", unit: "EA", requested: 10, found: 6, unavailable: 4, priceUsd: 2, ...p });

describe("supply", () => {
  it("carries quantities only when a product uses one unit", () => {
    const s = buildSupply({ availabilityRate: 90, requestedValue: "50", unavailableValue: "8", unpricedLines: 0, byProduct: [{ name: "Cabbage", requestedValue: 20, unavailableValue: 8, units: "EA", requestedQty: 10, unavailableQty: 4 }, { name: "Onions", requestedValue: 30, unavailableValue: 0, units: "KG, BAG", requestedQty: null, unavailableQty: null }], shortLines: [line({}), line({ product: "Onions", unit: "KG", orderId: "o2" })] });
    expect(s.products.find((p) => p.name === "Cabbage")).toMatchObject({ requestedQty: 10, unavailableQty: 4 });
    expect(s.products.find((p) => p.name === "Onions")).toMatchObject({ requestedQty: null, unavailableQty: null });
  });

  it("lists a repeat shortage only from two different orders for the same customer and product", () => {
    const rows = buildRepeatShortages([
      line({}),
      line({ orderId: "o1", reference: "ORD-1" }), // same order twice: still one order
      line({ customer: "Beta", orderId: "o3" }),
      line({ orderId: "o2", reference: "ORD-2", priceUsd: null }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ customer: "Alpha", product: "Cabbage", orders: 2, lines: 3, shortUsd: 16, unpricedLines: 1 });
    expect(rows[0].evidence.total).toBe(3);
    expect(buildRepeatShortages([line({}), line({ customer: "Beta", orderId: "o2" })])).toEqual([]);
  });
});

const del = (p: Partial<DeliveryIn>): DeliveryIn => ({ deliveryId: "d", orderId: "o", reference: "ORD", customer: "Alpha", outcome: "ACCEPTED_IN_FULL", dispatchedUsd: 100, acceptedUsd: 100, rejectedUsd: 0, unpricedLines: 0, rejections: [], ...p });

describe("delivery outcomes", () => {
  it("computes the accepted share and groups reasons as written, keeping blanks as 'No reason recorded'", () => {
    const o = buildDeliveryOutcomes([
      del({ reference: "A", acceptedUsd: 80, rejectedUsd: 20, rejections: [{ reason: "Over-ripe", quantity: 2, unit: "KG", valueUsd: 20, product: "Tomatoes" }] }),
      del({ reference: "B", acceptedUsd: 90, rejectedUsd: 10, rejections: [{ reason: "  over-RIPE ", quantity: 1, unit: "KG", valueUsd: 10, product: "Tomatoes" }, { reason: "", quantity: 3, unit: "EA", valueUsd: null, product: "Cabbage" }] }),
    ]);
    expect(o).toMatchObject({ deliveries: 2, dispatchedUsd: 200, acceptedUsd: 170, rejectedUsd: 30, acceptedPct: 85 });
    expect(o.reasons.map((r) => [r.reason, r.lines, r.valueUsd, r.unpricedLines])).toEqual([
      ["Over-ripe", 2, 30, 0],
      ["No reason recorded", 1, 0, 1],
    ]);
  });

  it("has no accepted share when nothing priced was dispatched", () => {
    expect(buildDeliveryOutcomes([del({ dispatchedUsd: 0, acceptedUsd: 0, unpricedLines: 2 })]).acceptedPct).toBeNull();
    expect(buildDeliveryOutcomes([]).deliveries).toBe(0);
  });
});

const trip = (p: Partial<TripInput>): TripInput => ({ tripId: "t", reference: "TRP", date: "2026-12-21", corridor: "North", vehicle: "V", driver: "D", drops: 4, status: "COMPLETE", basis: "SETTLED", tsp: "1000", tppCosted: "700", tripCost: "100", contribution: "200", partialAmount: null, missingCostLines: 0, missingPriceLines: 0, costBreakdown: [{ label: "Fuel", amount: "100" }], km: 200, kmBasis: "ACTUAL", ...p });

describe("cost per drop and per km", () => {
  it("divides the trip cash cost by drops and by distance, with an honest basis", () => {
    const [settled] = buildTrips([trip({})], true).trips;
    expect(settled).toMatchObject({ costPerDropUsd: 25, costPerKmUsd: 0.5, km: 200, kmBasis: "ACTUAL", costPerKmBasis: "SETTLED" });
    const [routed] = buildTrips([trip({ kmBasis: "ESTIMATED", basis: "PROVISIONAL" })], true).trips;
    expect(routed.costPerKmBasis).toBe("ESTIMATED"); // a routed distance makes the per-km figure an estimate
    const [noKm] = buildTrips([trip({ km: null })], true).trips;
    expect(noKm.costPerKmUsd).toBeNull();
    expect(noKm.costPerDropUsd).toBe(25);
    const [noCost] = buildTrips([trip({ tripCost: null, status: "NOT_COMPUTED", contribution: null })], true).trips;
    expect(noCost.costPerDropUsd).toBeNull();
  });

  it("shows none of it without cost permission", () => {
    const [t] = buildTrips([trip({})], false).trips;
    expect([t.costPerDropUsd, t.costPerKmUsd, t.costPerKmBasis]).toEqual([null, null, null]);
    expect(t.km).toBe(200); // distance is not a cost
  });
});

describe("customers: intelligence reuse", () => {
  it("adds last-invoice recency and open claims by customer, and leaves unknown customers blank", () => {
    const rows = withRecency(buildCustomers([{ invoiceNumber: "1", orderId: null, orderReference: null, customer: "Alpha", currency: "USD", invoiceTotal: "10" }, { invoiceNumber: "2", orderId: null, orderReference: null, customer: "Gamma", currency: "USD", invoiceTotal: "5" }], [], []), new Map([["Alpha", { daysSinceLastInvoice: 3, openClaims: 1 }]]));
    expect(rows.find((r) => r.customer === "Alpha")).toMatchObject({ daysSinceLastInvoice: 3, openClaims: 1 });
    expect(rows.find((r) => r.customer === "Gamma")).toMatchObject({ daysSinceLastInvoice: null, openClaims: null });
  });
});

describe("insights: impact, why it matters, what to consider", () => {
  it("every rule has fixed why and consider text", () => {
    expect(INSIGHT_RULES.map((r) => r.id)).toEqual(["slow-start", "customer-rejections", "product-short", "route-low-contribution", "trip-cost-outlier"]);
    for (const r of INSIGHT_RULES) {
      expect(r.whyItMatters.length).toBeGreaterThan(20);
      expect(r.consider.length).toBeGreaterThan(20);
    }
  });

  it("gives each raised insight an impact with its basis", () => {
    const out = buildInsights(
      { starts: [], deliveries: [1, 2, 3, 4].map((n) => del({ reference: `D${n}`, rejectedUsd: n === 1 ? 40 : 0 })), shortLines: [1, 2, 3].map((n) => line({ orderId: `o${n}` })), trips: null },
      true
    );
    const rej = out.find((i) => i.ruleId === "customer-rejections")!;
    expect(rej).toMatchObject({ impactUsd: 40, impactBasis: "ACTUAL" });
    const short = out.find((i) => i.ruleId === "product-short")!;
    expect(short).toMatchObject({ impactUsd: 24, impactBasis: "ACTUAL" });
    expect(short.whyItMatters).toMatch(/lost sale/);
  });

  it("flags a period trip at twice the 28-day median cost per drop, only with enough trips and cost permission", () => {
    const base = Array.from({ length: MIN_TRIP_COST_SAMPLE }, (_, n) => trip({ tripId: `l${n}`, tripCost: "100", drops: 4 }));
    const lookback = buildTrips(base, true).trips; // 25 per drop each
    const period = buildTrips([trip({ tripId: "p1", reference: "TRP-X", tripCost: "220", drops: 4 }), trip({ tripId: "p2", reference: "TRP-OK", tripCost: "190", drops: 4 })], true).trips; // 55 and 47.5 per drop
    const out = buildInsights({ starts: [], deliveries: [], shortLines: [], trips: lookback, periodTrips: period }, true);
    const flagged = out.filter((i) => i.ruleId === "trip-cost-outlier");
    expect(flagged).toHaveLength(1);
    expect(flagged[0].finding).toContain("TRP-X");
    expect(flagged[0]).toMatchObject({ impactUsd: 120, impactBasis: "SETTLED" }); // (55 - 25) x 4 drops
    // too few lookback trips: silent
    expect(buildInsights({ starts: [], deliveries: [], shortLines: [], trips: lookback.slice(1), periodTrips: period }, true).some((i) => i.ruleId === "trip-cost-outlier")).toBe(false);
    // no cost permission: silent
    expect(buildInsights({ starts: [], deliveries: [], shortLines: [], trips: lookback, periodTrips: period }, false).some((i) => i.ruleId === "trip-cost-outlier")).toBe(false);
  });
});

describe("period naming and fixture", () => {
  it("names periods for sentences", () => {
    expect(scopeOf("tue", true)).toBe("today");
    expect(scopeOf("tue", false)).toBe("on Tuesday");
    expect(scopeOf("month", false, "2026-11-01")).toBe("in November 2026");
  });

  it("the fixture exercises every Stage 2 section with sample data", () => {
    const { analysis } = fixtureBriefing();
    expect(analysis.repeatShortages.length).toBeGreaterThan(0);
    expect(analysis.deliveries.reasons.length).toBeGreaterThan(0);
    expect(analysis.productDeclines.rows.length).toBeGreaterThan(0);
    expect(analysis.trips.some((t) => t.costPerKmUsd !== null)).toBe(true);
    expect(analysis.insights.every((i) => i.whyItMatters && i.consider)).toBe(true);
  });
});
