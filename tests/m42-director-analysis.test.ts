import { describe, it, expect, vi, afterEach } from "vitest";
import { MIN_FLOW_SAMPLE, buildCustomers, buildFlow, buildInsights, buildSupply, buildTrips, median, hoursLabel, type DeliveryIn, type FlowEvent, type FlowWip, type ShortLine, type TripInput } from "@/lib/director/analysis";
import { fixtureAllowed, fixtureBriefing } from "@/lib/director/fixture";

/**
 * Milestone 42 -- the Director's evidence sections (pure). Under test: minimum samples ("too few" instead of a number),
 * the bottleneck rule, cost gating, USD-only sums, insights that appear only when their rule and sample hold, and the
 * development-only fixture.
 */

const T0 = Date.UTC(2026, 11, 21, 6, 0);
const at = (h: number) => new Date(T0 + h * 3_600_000);
const wip: FlowWip = { approval: { count: 2, oldestHours: 10 }, "to-picking": { count: 0, oldestHours: null }, picking: { count: 0, oldestHours: null }, "to-departure": { count: 3, oldestHours: 30 }, "on-road": { count: 1, oldestHours: 2 } };
const ev = (stage: FlowEvent["stage"], hours: number, i = 0): FlowEvent => ({ stage, start: at(0), end: at(hours), orderId: `o${i}`, reference: `ORD-${i}`, customer: `C${i % 2}` });

describe("helpers", () => {
  it("median and hour labels", () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(hoursLabel(0.5)).toBe("30 min");
    expect(hoursLabel(5)).toBe("5 h");
    expect(hoursLabel(72)).toBe("3 days");
  });
});

describe("flow", () => {
  it("shows a median only from the minimum sample and names no bottleneck with fewer than two measured steps", () => {
    const f = buildFlow([1, 2, 3, 4].map((h, i) => ev("approval", h, i)), wip, "today");
    const a = f.stages.find((s) => s.key === "approval")!;
    expect(MIN_FLOW_SAMPLE).toBe(5);
    expect(a.sample).toBe(4);
    expect(a.enough).toBe(false);
    expect(a.medianHours).toBeNull();
    expect(f.bottleneck).toBeNull();
    expect(f.note).toMatch(/no bottleneck/i);
  });

  it("names the step with the longest median as the bottleneck, and leaves back-dated steps out", () => {
    const events = [...[1, 2, 3, 4, 5].map((h, i) => ev("approval", h, i)), ...[10, 20, 30, 40, 50].map((h, i) => ev("to-departure", h, i)), ev("approval", -3, 9)];
    const f = buildFlow(events, wip, "this week");
    expect(f.bottleneck?.key).toBe("to-departure");
    expect(f.bottleneck?.reason).toContain("3 order(s) are in it now");
    const a = f.stages.find((s) => s.key === "approval")!;
    expect(a.medianHours).toBe(3);
    expect(a.excluded).toBe(1);
    expect(f.stages.find((s) => s.key === "to-departure")!.evidence.rows[0].cells[2]).toBe("2.1 days"); // slowest first
  });
});

const shorts: ShortLine[] = [
  { orderId: "o1", reference: "ORD-1", customer: "Alpha", product: "Cabbage", unit: "EA", requested: 10, found: 6, unavailable: 4, priceUsd: 2 },
  { orderId: "o2", reference: "ORD-2", customer: "Beta", product: "Cabbage", unit: "EA", requested: 10, found: 8, unavailable: 2, priceUsd: 2 },
  { orderId: "o3", reference: "ORD-3", customer: "Alpha", product: "Cabbage", unit: "EA", requested: 5, found: 0, unavailable: 5, priceUsd: null },
  { orderId: "o4", reference: "ORD-4", customer: "Beta", product: "Onions", unit: "KG", requested: 10, found: 9, unavailable: 1, priceUsd: 1 },
];

describe("supply", () => {
  it("ranks products by value not supplied and attaches their short lines", () => {
    const s = buildSupply({ availabilityRate: 90, requestedValue: "100", unavailableValue: "13", unpricedLines: 1, byProduct: [{ name: "Onions", requestedValue: 10, unavailableValue: 1, units: "KG" }, { name: "Cabbage", requestedValue: 40, unavailableValue: 12, units: "EA" }, { name: "Maize", requestedValue: 50, unavailableValue: 0, units: "BAG" }], shortLines: shorts });
    expect(s.products.map((p) => p.name)).toEqual(["Cabbage", "Onions"]);
    expect(s.products[0].ordersShort).toBe(3);
    expect(s.products[0].availability).toBe(70);
    expect(s.products[0].evidence.rows.find((r) => r.cells[0] === "ORD-3")?.cells[5]).toBe("no USD price");
  });
});

const trip = (p: Partial<TripInput>): TripInput => ({ tripId: "t", reference: "TRP", date: "2026-12-21", corridor: "North", vehicle: "V", driver: "D", drops: 2, status: "COMPLETE", basis: "SETTLED", tsp: "1000", tppCosted: "700", tripCost: "100", contribution: "200", partialAmount: null, missingCostLines: 0, missingPriceLines: 0, costBreakdown: [{ label: "Fuel", amount: "100" }], ...p });

describe("trips and routes", () => {
  it("computes margin only for complete trips and labels the basis", () => {
    const { trips } = buildTrips([trip({ tripId: "a" }), trip({ tripId: "b", status: "PARTIAL", contribution: null, missingCostLines: 2, basis: "PROVISIONAL" }), trip({ tripId: "c", status: "NOT_COMPUTED", contribution: null, tripCost: null, basis: null })], true);
    expect(trips[0].marginPct).toBe(20);
    expect(trips[0].basis).toBe("SETTLED");
    expect(trips[1].contributionUsd).toBeNull();
    expect(trips[1].basis).toBe("ESTIMATED");
    expect(trips[2].basis).toBe("MISSING");
  });

  it("hides every cost figure without permission", () => {
    const { trips, routes } = buildTrips([trip({})], false);
    expect(trips[0].goodsCostUsd).toBeNull();
    expect(trips[0].tripCostUsd).toBeNull();
    expect(trips[0].contributionUsd).toBeNull();
    expect(trips[0].marginPct).toBeNull();
    expect(trips[0].evidence).toBeNull();
    expect(trips[0].basis).toBe("UNAVAILABLE");
    expect(routes[0].contributionUsd).toBeNull();
    expect(routes[0].medianMarginPct).toBeNull();
  });

  it("shows a corridor median margin only from three complete trips", () => {
    const two = buildTrips([trip({ tripId: "a" }), trip({ tripId: "b" })], true).routes[0];
    expect(two.enough).toBe(false);
    expect(two.medianMarginPct).toBeNull();
    const three = buildTrips([trip({ tripId: "a" }), trip({ tripId: "b" }), trip({ tripId: "c", contribution: "50" })], true).routes[0];
    expect(three.medianMarginPct).toBe(20);
    expect(three.contributionUsd).toBe(450);
  });
});

const del = (customer: string, rejected: number, i: number): DeliveryIn => ({ deliveryId: `d${i}`, orderId: `o${i}`, reference: `ORD-${i}`, customer, outcome: rejected ? "PARTIALLY_REJECTED" : "ACCEPTED_IN_FULL", dispatchedUsd: 100, rejectedUsd: rejected, unpricedLines: 0 });

describe("customers", () => {
  it("adds USD invoices only and computes rejection and shortage per customer", () => {
    const rows = buildCustomers(
      [
        { invoiceNumber: "1", orderId: "o1", orderReference: "ORD-1", customer: "Alpha", currency: "USD", invoiceTotal: "500" },
        { invoiceNumber: "2", orderId: null, orderReference: null, customer: "Alpha", currency: "ZWG", invoiceTotal: "9000" },
      ],
      [del("Alpha", 20, 1), del("Alpha", 0, 2)],
      shorts
    );
    const a = rows.find((r) => r.customer === "Alpha")!;
    expect(a.invoicedUsd).toBe(500);
    expect(a.otherCurrencyInvoices).toBe(1);
    expect(a.rejectionPct).toBe(10);
    expect(a.shortUsd).toBe(8); // the unpriced line is not valued
    expect(rows[0].customer).toBe("Alpha");
  });
});

describe("insights", () => {
  it("stays silent below each rule's minimum sample", () => {
    const out = buildInsights({ approvals: Array.from({ length: 9 }, (_, i) => ev("approval", 48, i)), deliveries: [del("Alpha", 90, 1), del("Alpha", 90, 2), del("Alpha", 90, 3)], shortLines: shorts.slice(0, 2), trips: null }, true);
    expect(out).toEqual([]);
  });

  it("raises each rule when its threshold and sample hold, with evidence", () => {
    const out = buildInsights(
      {
        approvals: Array.from({ length: 10 }, (_, i) => ev("approval", 30, i)),
        deliveries: [del("Alpha", 50, 1), del("Alpha", 0, 2), del("Alpha", 0, 3), del("Alpha", 0, 4), del("Beta", 5, 5), del("Beta", 0, 6), del("Beta", 0, 7), del("Beta", 0, 8)],
        shortLines: shorts,
        trips: buildTrips([1, 2, 3, 4].map((n) => trip({ tripId: `t${n}`, corridor: "West", contribution: "30" })), true).trips,
      },
      true
    );
    expect(out.map((i) => i.ruleId).sort()).toEqual(["customer-rejections", "product-short", "route-low-contribution", "slow-approval"]);
    const rej = out.find((i) => i.ruleId === "customer-rejections")!;
    expect(rej.finding).toContain("Alpha"); // 12.5% for Alpha; 1.25% for Beta is under 10%
    expect(rej.sample).toBe(4);
    expect(out.every((i) => i.evidence.total > 0 && i.rule.length > 0 && i.minSample.length > 0)).toBe(true);
    expect(out.every((i) => !/profit/i.test(i.finding))).toBe(true);
  });

  it("never raises the route rule without cost permission", () => {
    const out = buildInsights({ approvals: [], deliveries: [], shortLines: [], trips: buildTrips([1, 2, 3, 4].map((n) => trip({ tripId: `t${n}`, corridor: "West", contribution: "30" })), true).trips }, false);
    expect(out).toEqual([]);
  });
});

describe("development fixture", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is allowed in development and test only", () => {
    expect(fixtureAllowed("development")).toBe(true);
    expect(fixtureAllowed("test")).toBe(true);
    expect(fixtureAllowed("production")).toBe(false);
    expect(fixtureAllowed(undefined)).toBe(false);
  });

  it("is sample data, says so, and builds through the real builders", () => {
    const f = fixtureBriefing();
    expect(f.title).toMatch(/sample/i);
    expect(f.brief.ladder[4].value).toBeNull();
    expect(f.analysis.flow.bottleneck?.key).toBe("to-departure");
    expect(f.analysis.insights.length).toBeGreaterThan(0);
    expect(JSON.stringify(f)).not.toMatch(/net profit/i);
  });

  it("the fixture page is a 404 in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.doMock("next/navigation", () => ({ notFound: () => { throw new Error("NEXT_NOT_FOUND"); } }));
    vi.doMock("@/components/briefing/sections", () => ({ ControlBar: () => null, DirectorAnalysisView: () => null }));
    vi.doMock("@/app/reports/director/_components/director-brief", () => ({ DirectorBriefView: () => null }));
    const { default: Page } = await import("@/app/reports/director/fixture/page");
    expect(() => Page()).toThrow("NEXT_NOT_FOUND");
  });
});
