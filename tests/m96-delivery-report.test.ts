import { describe, expect, it } from "vitest";
import { buildCashReport, buildDeliveryReport, buildTripReport, deliveryFindings, groupTrips, onTime, type CashFact, type DeliveryFact, type TripFact } from "@/lib/trips/delivery-report-core";
import { deliverySheets } from "@/lib/trips/delivery-sheets";

/** Milestone 96: left is not delivered, delivered is not accepted, and what is not known is never zero. */
const f = { from: "2026-12-01", to: "2026-12-10", today: "2026-12-10" };
const order = (x: Partial<DeliveryFact> & { id: string }): DeliveryFact => ({ orderId: x.id, reference: `ORD-${x.id}`, customerId: "a", customer: "Shop A", tripId: "t", tripReference: "TRP-1", left: "2026-12-02", asked: "2026-12-03", recorded: "2026-12-03", overdue: false, outcome: "ACCEPTED_IN_FULL", value: 100, rejected: 0, ...x });
const orders = [
  order({ id: "1" }),
  order({ id: "2", recorded: "2026-12-04", outcome: "PARTIALLY_REJECTED", rejected: 25.5 }),
  order({ id: "3", recorded: null, outcome: null, overdue: true, rejected: null, value: 40 }),
  order({ id: "4", left: "2026-12-10", asked: "2026-12-11", recorded: null, outcome: null, rejected: null, value: null, customerId: "b", customer: "Shop B", tripId: null, tripReference: null }),
  order({ id: "5", left: "2026-12-05", asked: null, recorded: "2026-12-09", outcome: "FULLY_REJECTED", rejected: 100, customerId: "b", customer: "Shop B" }),
];

describe("M96 deliveries", () => {
  const r = buildDeliveryReport(orders, f);
  it("keeps left, delivered and accepted apart, in parts that add up", () => {
    expect([r.left, r.delivered, r.full, r.part, r.refused, r.out]).toEqual([5, 3, 1, 1, 1, 2]);
    expect(r.full + r.part + r.refused + r.out).toBe(r.left);
    expect(r.fullPercent).toBe(33.3);
    expect([r.rejected, r.value, r.unvalued, r.noTrip]).toEqual([125.5, 340, 1, 1]);
  });
  it("judges the day asked for only when it can be known", () => {
    expect([onTime(orders[0]!, f.today), onTime(orders[1]!, f.today), onTime(orders[2]!, f.today), onTime(orders[3]!, f.today), onTime(orders[4]!, f.today)]).toEqual([true, false, false, null, null]);
    expect([r.dated, r.onTime, r.onTimePercent]).toEqual([3, 1, 33.3]);
  });
  it("counts each delivery in one speed, and each order in one bar", () => {
    expect(r.speeds.map((s) => s.deliveries)).toEqual([0, 1, 1, 1]);
    expect(r.points).toHaveLength(10);
    expect(r.points.reduce((s, p) => s + p.full + p.part + p.refused + p.out, 0)).toBe(r.left);
    expect(buildDeliveryReport(orders, { ...f, to: "2026-12-31" }).points.map((p) => p.bucket)).toEqual(["2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]);
  });
  it("names only what left too long ago as overdue", () => expect([r.overdue, r.overdueValue, r.overdueOldest, r.rows[0]!.id]).toEqual([1, 40, 8, "3"]));
  it("customers add up to the whole", () => {
    for (const k of ["left", "delivered", "full", "value", "rejected"] as const) expect(r.customers.reduce((s, c) => s + c[k], 0)).toBe(r[k]);
  });
  it("has no percentage of nothing", () => expect(buildDeliveryReport([], f)).toMatchObject({ left: 0, fullPercent: null, onTimePercent: null, overdueOldest: null }));
});

const trip = (x: Partial<TripFact> & { tripId: string }): TripFact => ({ reference: x.tripId, left: "2026-12-02", routeId: "r", route: "Mutare", vehicleId: "v", truck: "AFK", driverId: "d", driver: "Sam", orders: 3, drops: 2, value: 500, valueComplete: true, cost: 50, provisional: false, km: 100, hired: false, fuelL100: 12, fuelStandardL100: 11, ...x });
const trips = [trip({ tripId: "1" }), trip({ tripId: "2", drops: 1, orders: 1, value: 100, cost: 70, hired: true, vehicleId: "h", truck: "AGT", km: null }), trip({ tripId: "3", cost: null, value: 900 }), trip({ tripId: "4", valueComplete: false, value: 10, cost: 30, routeId: null, route: null, hired: null })];

describe("M96 trips", () => {
  const r = buildTripReport(trips);
  it("compares cost with goods only on trips where both are known", () => {
    expect(r.all).toMatchObject({ trips: 4, orders: 10, drops: 7, value: 1510, counted: 2, cost: 120, costPerDrop: 40, costPer100: 20 });
    expect([r.noCost, r.noCostValue]).toEqual([1, 900]);
    expect(r.all.costPerKm).toBe(0.4); // trips 1 and 4: 80 over 200 km. Trip 2 has no distance, trip 3 no cost.
  });
  it("sets our trucks against hired ones, and says when nobody knows", () => {
    expect(r.owners.map((o) => [o.key, o.trips, o.costPer100]).sort()).toEqual([["hired", 1, 70], ["own", 2, 10], ["unknown", 1, null]]);
    expect(r.trucks.map((t) => [t.label, t.hired])).toEqual([["AFK", null], ["AGT", true]]);
  });
  it("routes, trucks and drivers hold every trip once", () => { for (const list of [r.routes, r.trucks, r.drivers, r.owners]) expect(list.reduce((s, g) => s + g.trips, 0)).toBe(4); });
  it("does not average nothing", () => expect(groupTrips("x", "x", [])).toMatchObject({ trips: 0, ordersPerTrip: 0, valuePerTrip: 0, cost: null, costPer100: null, costPerKm: null, fuelL100: null }));
});

const cash = (x: Partial<CashFact> & { tripId: string }): CashFact => ({ reference: x.tripId, left: "2026-12-02", driver: "Sam", truck: "AFK", settled: true, given: 100, spent: 0, noReceipt: 0, returned: 0, ...x });
const money = [cash({ tripId: "1", spent: 80, noReceipt: 30, returned: 20 }), cash({ tripId: "2", spent: 60, returned: 10 }), cash({ tripId: "3", spent: 110 }), cash({ tripId: "4" }), cash({ tripId: "5", settled: false }), cash({ tripId: "6", returned: 100 })];

describe("M96 trip cash", () => {
  const r = buildCashReport(money);
  it("accounts for every dollar given on settled trips", () => {
    const s = r.settled;
    expect(s).toEqual({ trips: 5, given: 500, returned: 130, withReceipt: 220, withoutReceipt: 30, unlisted: 100, unlistedTrips: 1, missing: 30, missingTrips: 1, crewPaid: 10, crewPaidTrips: 1 });
    expect(s.returned + s.withReceipt + s.withoutReceipt + s.unlisted + s.missing - s.crewPaid).toBe(s.given);
  });
  it("does not call spend that was never written down a shortfall, nor an open trip", () => {
    expect(r.rows.find((x) => x.tripId === "4")).toMatchObject({ state: "unlisted", difference: null });
    expect(r.rows.find((x) => x.tripId === "5")).toMatchObject({ state: "open", difference: null });
    expect(r.rows.find((x) => x.tripId === "6")).toMatchObject({ state: "listed", difference: 0 });
    expect(r.open).toEqual({ trips: 1, given: 100 });
  });
});

describe("M96 what to decide, and who may see costs", () => {
  const link = (tab: string, extra = {}) => `${tab}${JSON.stringify(extra)}`;
  const d = buildDeliveryReport(orders, f);
  it("puts the most money first and has nothing to say about nothing", () => {
    const many = buildTripReport([...trips, trip({ tripId: "5", drops: 1, cost: 60 })]);
    const out = deliveryFindings(d, many, buildCashReport(money), { trips: 2, late: 1, lateUsd: 75, oldestDays: 4 }, { orders: 1, value: 300, oldest: "2026-12-08" }, link);
    expect(out.map((x) => [x.key, x.amount])).toEqual([["planned", 300], ["single", 130], ["rejected", 125.5], ["unlisted", 100], ["unsettled", 75], ["overdue", 40], ["missing", 30]]);
    expect(deliveryFindings(buildDeliveryReport([], f), buildTripReport([]), buildCashReport([]), null, null, link)).toEqual([]);
  });
  it("gives no cost to somebody who may not see it", () => {
    const hidden = buildTripReport(trips.map((t) => ({ ...t, cost: null })));
    const base = { deliveries: null, cash: null, open: null, planned: null, failed: [] };
    const before = groupTrips("b", "b", []);
    expect(JSON.stringify(deliverySheets({ ...base, trips: { ...hidden, truncated: false, before, costs: null } }, f).map((s) => [s.title, s.head]))).not.toMatch(/cost/i);
    expect(JSON.stringify(deliverySheets({ ...base, trips: { ...buildTripReport(trips), truncated: false, before, costs: { total: 150, rows: [] } } }, f).map((s) => [s.title, s.head]))).toMatch(/cost/i);
    expect(deliveryFindings(null, hidden, null, null, null, link)).toEqual([]);
  });
});
