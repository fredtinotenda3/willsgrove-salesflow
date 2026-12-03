import { describe, expect, it } from "vitest";
import { computeEconomics, groupLinesByProduct, groupOrders, rankBy, waterfallTotals, weekStart, type EconTripInput, type EconLineInput } from "@/lib/profitability/economics";
import { costStructure, fleetEfficiency, minimumOrderInsight, productCorridorHeatmap, weekList, weeklySeries } from "@/lib/profitability/views";
import { splitLostSales } from "@/lib/profitability/leakage-core";
import { bridgeBars } from "@/lib/profitability/bridge";

const costed = (cost: string) => ({ status: "COSTED" as const, unitCost: "0", cost });
const line = (over: Partial<EconLineInput> = {}): EconLineInput => ({ productId: "p1", productName: "Tomatoes", sapItemCode: "0001", unit: "KG", quantity: "10", unitPrice: "2.00", delivered: true, rejectedQuantity: "0", cost: costed("12.00"), ...over });

function trip(over: Partial<EconTripInput> = {}): EconTripInput {
  return {
    tripId: "t1",
    reference: "TRP-1",
    status: "SETTLED",
    date: "2026-11-25",
    vehicleId: "v1",
    vehicleLabel: "ABC123",
    driverId: "d1",
    driverName: "Driver One",
    corridorId: "c1",
    corridorName: "Harare - Chinhoyi",
    actualKm: 200,
    routedKm: 180,
    routedBasis: "ROUTED",
    costUsd: { total: "20.00", bases: ["ACTUAL"], provisional: false },
    otherCostCurrencies: [],
    costBreakdown: [{ category: "Fuel (company account)", amount: "15.00" }, { category: "Tolls", amount: "5.00" }],
    allocationMethod: "PER_DROP_THEN_VALUE",
    advanceIssuedUsd: "30.00",
    actualCashUsd: "20.00",
    fuelLitres: 24,
    fuelStandardL100: 11,
    orders: [
      { orderId: "o1", reference: "ORD-1", customerId: "k1", customerName: "Shop A", currency: "USD", stopKey: "s1", lines: [line()] },
      { orderId: "o2", reference: "ORD-2", customerId: "k2", customerName: "Shop B", currency: "USD", stopKey: "s2", lines: [line({ quantity: "2", unitPrice: "3.00", cost: { status: "COST_NOT_LOADED" } })] },
    ],
    ...over,
  };
}

describe("trip economics (USD only, two profit levels never blended)", () => {
  const e = computeEconomics([trip()]);
  it("allocates the trip cost per drop and computes delivery-adjusted sales", () => {
    const [o1, o2] = e.orders;
    expect(o1.sales).toBe("20.00");
    expect(o1.allocatedCost).toBe("10.00");
    expect(o1.deliveryAdjusted).toBe("10.00");
    expect(o2.sales).toBe("6.00");
    expect(o2.deliveryAdjusted).toBe("-4.00");
    expect(o2.lossOnDelivery).toBe(true);
  });
  it("true margin only where every line is costed; otherwise null with the reason", () => {
    expect(e.orders[0].trueMargin).toBe("-2.00");
    expect(e.orders[1].trueMargin).toBeNull();
    expect(e.orders[1].marginNote).toMatch(/Cost not loaded/);
    expect(e.trips[0].trueMargin).toBeNull();
    expect(e.trips[0].costedOrders).toBe(1);
  });
  it("trip figures: per km on the actual distance, per drop, advance vs actual, fuel vs standard", () => {
    const t = e.trips[0];
    expect(t.sales).toBe("26.00");
    expect(t.deliveryAdjusted).toBe("6.00");
    expect(t.kmBasis).toBe("ACTUAL");
    expect(t.profitPerKm).toBe("0.03");
    expect(t.costPerKm).toBe("0.10");
    expect(t.costPerDrop).toBe("10.00");
    expect(t.advanceVsActual).toBe("-10.00");
    expect(t.fuelL100).toBe(12);
  });
  it("orders in other currencies are excluded and counted, never converted", () => {
    const x = computeEconomics([trip({ orders: [...trip().orders, { orderId: "o3", reference: "ORD-3", customerId: "k3", customerName: "Shop C", currency: "ZWG", stopKey: "s3", lines: [line()] }] })]);
    expect(x.trips[0].excludedOrders).toBe(1);
    expect(x.orders.map((o) => o.orderId)).toEqual(["o1", "o2"]);
  });
  it("a missing price makes sales unknown (not zero) and blocks the trip result", () => {
    const x = computeEconomics([trip({ orders: [{ ...trip().orders[0], lines: [line({ unitPrice: null })] }] })]);
    expect(x.orders[0].sales).toBeNull();
    expect(x.orders[0].marginNote).toMatch(/no approved price/);
    expect(x.trips[0].missingPriceOrders).toBe(1);
    expect(x.trips[0].deliveryAdjusted).toBeNull();
  });
  it("no USD trip cost = no delivery-adjusted figure (unknown, not free)", () => {
    const x = computeEconomics([trip({ costUsd: null, costBreakdown: [] })]);
    expect(x.orders[0].deliveryAdjusted).toBeNull();
    expect(x.trips[0].cost).toBeNull();
    expect(x.trips[0].costBases).toEqual(["MISSING"]);
  });
  it("lines carry their share of the order's delivery cost by line value", () => {
    const x = computeEconomics([trip({ orders: [{ ...trip().orders[0], lines: [line({ quantity: "5" }), line({ productId: "p2", productName: "Onions", quantity: "15", unitPrice: "2.00" })] }] })]);
    const shares = x.lines.map((l) => Number(l.allocatedCost));
    expect(shares[0] + shares[1]).toBeCloseTo(20, 6);
    expect(shares[1] / shares[0]).toBeCloseTo(3, 6);
  });
  it("aggregates, ranks and builds the waterfall", () => {
    const byCustomer = groupOrders(e.orders, (o) => ({ key: o.customerId, label: o.customerName }));
    expect(byCustomer.find((r) => r.key === "k2")?.trueMargin).toBeNull();
    expect(byCustomer.find((r) => r.key === "k1")?.costPercentOfSales).toBe(50);
    expect(rankBy(byCustomer, (r) => r.deliveryAdjusted, "asc", 1)[0].key).toBe("k2");
    const products = groupLinesByProduct(e.lines);
    expect(products[0].lines).toBe(2);
    expect(products[0].trueMargin).toBeNull();
    const w = waterfallTotals(e.orders);
    expect(w).toMatchObject({ sales: "26.00", deliveryCost: "20.00", deliveryAdjusted: "6.00", costedAdjusted: "10.00", uncostedAdjusted: "-4.00", productCost: "12.00", trueMargin: "-2.00", costedOrders: 1, includedOrders: 2 });
  });
  it("week starts on Monday", () => {
    expect(weekStart("2026-12-02")).toBe("2026-11-30");
    expect(weekStart("2026-11-30")).toBe("2026-11-30");
    expect(weekStart("2026-12-06")).toBe("2026-11-30");
  });
});

describe("profitability views", () => {
  const e = computeEconomics([trip(), trip({ tripId: "t2", reference: "TRP-2", date: "2026-11-18", corridorId: null, corridorName: null, costBreakdown: [{ category: "Tolls", amount: "20.00" }] })]);
  it("cost structure shares add to 100%", () => {
    const s = costStructure(e.costBreakdown);
    expect(s.total).toBe("40.00");
    expect(s.rows[0]).toEqual({ category: "Tolls", amount: 25, percent: 62.5 });
    expect(s.rows.reduce((a, r) => a + r.percent, 0)).toBeCloseTo(100, 5);
  });
  it("weekly series puts each trip in its Monday week, empty weeks as zero", () => {
    const weeks = weekList("2026-11-25", 3);
    expect(weeks).toEqual(["2026-11-09", "2026-11-16", "2026-11-23"]);
    const s = weeklySeries(e, weeks);
    expect(s[0]).toMatchObject({ trips: 0, sales: 0, costPercentOfSales: null });
    expect(s[1]).toMatchObject({ trips: 1, sales: 26, cost: 20, costPercentOfSales: 76.9 });
    expect(s[2].byCategory).toEqual({ "Fuel (company account)": 15, Tolls: 5 });
  });
  it("minimum-order insight: average cost per drop and the orders below it", () => {
    expect(minimumOrderInsight(e)).toMatchObject({ averageCostPerDrop: "10.00", drops: 4, ordersBelow: 2, ordersConsidered: 4 });
    expect(minimumOrderInsight(computeEconomics([]))).toBeNull();
  });
  it("heatmap by product and corridor, trips without a corridor grouped last", () => {
    const h = productCorridorHeatmap(e.lines, e.trips, 10);
    expect(h.corridors).toEqual(["Harare - Chinhoyi", "No corridor"]);
    expect(h.cells.length).toBe(2);
  });
  it("fleet efficiency averages fuel against the standard", () => {
    const [v] = fleetEfficiency(e.trips, (t) => ({ key: t.vehicleId, label: t.vehicleLabel }));
    expect(v).toMatchObject({ trips: 2, km: 400, costPerKm: 0.1, fuelL100: 12, fuelStandardL100: 11 });
  });
  it("bridge bars float decreases from the previous total", () => {
    const b = bridgeBars([{ label: "Sales", value: 100, kind: "total" }, { label: "Delivery", value: 30, kind: "decrease" }, { label: "Adjusted", value: 70, kind: "total" }]);
    expect(b[1]).toEqual({ label: "Delivery", base: 70, bar: 30, value: -30, kind: "decrease" });
  });
});

describe("lost sales split (never blended)", () => {
  it("separates confirmed lost from awaiting decision; unpriced counted, not zero", () => {
    const s = splitLostSales([
      { status: "CONFIRMED_LOST", confirmedLostQuantity: "5", outstandingQuantity: "0", estimatedUnitPrice: "2", lineApprovedUnitPrice: null, lineCustomerUnitPrice: null },
      { status: "PENDING_DECISION", confirmedLostQuantity: "0", outstandingQuantity: "3", estimatedUnitPrice: null, lineApprovedUnitPrice: "4", lineCustomerUnitPrice: null },
      { status: "AWAITING_SUPPLY", confirmedLostQuantity: "0", outstandingQuantity: "1", estimatedUnitPrice: null, lineApprovedUnitPrice: null, lineCustomerUnitPrice: null },
      { status: "PARTIALLY_CANCELLED", confirmedLostQuantity: "2", outstandingQuantity: "2", estimatedUnitPrice: null, lineApprovedUnitPrice: null, lineCustomerUnitPrice: "1" },
      { status: "SUPERSEDED", confirmedLostQuantity: "9", outstandingQuantity: "9", estimatedUnitPrice: "9", lineApprovedUnitPrice: null, lineCustomerUnitPrice: null },
    ]);
    expect(s.failures).toBe(4);
    expect(s.confirmed).toEqual({ count: 2, value: "12.00", unpriced: 0 });
    expect(s.awaiting).toEqual({ count: 2, value: "12.00", unpriced: 1 });
  });
});
