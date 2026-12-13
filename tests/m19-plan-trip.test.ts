import { describe, expect, it } from "vitest";
import { MAX_ORDERS_PER_PLAN, dispatchableQuantity, planTripSchema, addOrdersSchema, summariseCash, summarisePlan, type PlanCandidate } from "@/lib/trips/plan-core";

const base = { vehicleId: "v", driverId: "d", assistantId: "a", orderIds: ["o1", "o2"] };
const cand = (over: Partial<PlanCandidate>): PlanCandidate => ({ orderId: "o", customerId: "c1", customerLocationId: "l1", deliveryAddress: null, currency: "USD", value: "100.00", ...over });

describe("planTripSchema", () => {
  it("accepts crew, vehicle and several orders", () => {
    expect(planTripSchema.safeParse(base).success).toBe(true);
  });
  it("needs at least one order and refuses duplicates", () => {
    expect(planTripSchema.safeParse({ ...base, orderIds: [] }).success).toBe(false);
    const dup = planTripSchema.safeParse({ ...base, orderIds: ["o1", "o1"] });
    expect(dup.success).toBe(false);
  });
  it("caps the number of orders", () => {
    const many = Array.from({ length: MAX_ORDERS_PER_PLAN + 1 }, (_, i) => `o${i}`);
    expect(planTripSchema.safeParse({ ...base, orderIds: many }).success).toBe(false);
  });
  it("needs vehicle, driver and assistant", () => {
    expect(planTripSchema.safeParse({ ...base, vehicleId: "" }).success).toBe(false);
    expect(planTripSchema.safeParse({ ...base, driverId: "" }).success).toBe(false);
    expect(planTripSchema.safeParse({ ...base, assistantId: "" }).success).toBe(false);
  });
  it("addOrdersSchema mirrors the order rules", () => {
    expect(addOrdersSchema.safeParse({ orderIds: ["a"] }).success).toBe(true);
    expect(addOrdersSchema.safeParse({ orderIds: ["a", "a"] }).success).toBe(false);
    expect(addOrdersSchema.safeParse({ orderIds: [] }).success).toBe(false);
  });
});

describe("summarisePlan", () => {
  it("same customer and place is one drop", () => {
    const s = summarisePlan([cand({ orderId: "1" }), cand({ orderId: "2" }), cand({ orderId: "3", customerId: "c2", customerLocationId: "l9" })]);
    expect(s.invoices).toBe(3);
    expect(s.drops).toBe(2);
    expect(s.sales).toEqual([{ currency: "USD", amount: "300.00" }]);
  });
  it("never adds across currencies, and an unpriced line makes that currency unknown rather than zero", () => {
    const s = summarisePlan([cand({ orderId: "1" }), cand({ orderId: "2", currency: "ZWG", value: "50.00" }), cand({ orderId: "3", value: null })]);
    expect(s.sales).toEqual([{ currency: "USD", amount: null }, { currency: "ZWG", amount: "50.00" }]);
  });
});

describe("summariseCash and dispatchableQuantity", () => {
  it("sums valid cash lines per currency and skips malformed amounts", () => {
    expect(summariseCash([{ currency: "usd", amount: "20" }, { currency: "USD", amount: "10.5" }, { currency: "USD", amount: "abc" }])).toEqual([{ currency: "USD", amount: "30.50" }]);
  });
  it("is min(picked, invoiced) - dispatched, never negative", () => {
    expect(dispatchableQuantity("100", "80", "30").toString()).toBe("50");
    expect(dispatchableQuantity("60", "80", "0").toString()).toBe("60");
    expect(dispatchableQuantity("60", "80", "70").toString()).toBe("0");
  });
});

describe("manual merge and split of drops", () => {
  const a = cand({ orderId: "a", customerId: "c1", customerLocationId: "l1" });
  const b = cand({ orderId: "b", customerId: "c1", customerLocationId: "l1" });
  const c = cand({ orderId: "c", customerId: "c2", customerLocationId: "l2" });

  it("the default rule numbers same customer and place as one drop", async () => {
    const { defaultDropNumbers } = await import("@/lib/trips/plan-core");
    expect(defaultDropNumbers([a, b, c])).toEqual({ a: 1, b: 1, c: 2 });
  });
  it("a hand-made grouping changes the drop count: split a pair, merge two places", () => {
    expect(summarisePlan([a, b, c]).drops).toBe(2);
    expect(summarisePlan([a, b, c], { a: 1, b: 2, c: 3 }).drops).toBe(3);
    expect(summarisePlan([a, b, c], { a: 1, b: 1, c: 1 }).drops).toBe(1);
  });
  it("the plan schema takes a drop for every order or none, and only for orders on the trip", () => {
    expect(planTripSchema.safeParse({ ...base, drops: { o1: 1, o2: 1 } }).success).toBe(true);
    expect(planTripSchema.safeParse({ ...base, drops: { o1: 1 } }).success).toBe(false);
    expect(planTripSchema.safeParse({ ...base, drops: { o1: 1, zzz: 2 } }).success).toBe(false);
    expect(planTripSchema.safeParse({ ...base, drops: { o1: 0, o2: 1 } }).success).toBe(false);
  });
});
