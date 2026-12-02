import { describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { allocateTripCost, type AllocationOrder } from "@/lib/trips/allocation";

const o = (orderId: string, stopKey: string, salesValue: string | null, extra: Partial<AllocationOrder> = {}): AllocationOrder => ({ orderId, stopKey, salesValue, salesCurrency: "USD", quantity: "10", unit: "KG", ...extra });
const total = (shares: { amount: string }[]) => shares.reduce((s, x) => s.plus(new Prisma.Decimal(x.amount)), new Prisma.Decimal(0)).toFixed(4);

describe("allocateTripCost", () => {
  it("per drop, then by value inside the drop (the default)", () => {
    // Two drops: Chinhoyi (one order), Karoi (two orders 300 / 100).
    const r = allocateTripCost("120", "PER_DROP_THEN_VALUE", [o("a", "chinhoyi", "1000"), o("b", "karoi", "300"), o("c", "karoi", "100")]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = Object.fromEntries(r.shares.map((s) => [s.orderId, s.amount]));
    expect(by).toEqual({ a: "60.0000", b: "45.0000", c: "15.0000" });
    expect(total(r.shares)).toBe("120.0000");
    expect(r.explanation).toMatch(/2 drop/);
  });

  it("a drop with no usable value splits equally between its orders, and says so", () => {
    const r = allocateTripCost("90", "PER_DROP_THEN_VALUE", [o("a", "x", "50"), o("b", "y", null), o("c", "y", "0")]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = Object.fromEntries(r.shares.map((s) => [s.orderId, s.amount]));
    expect(by).toEqual({ a: "45.0000", b: "22.5000", c: "22.5000" });
    expect(r.explanation).toMatch(/split equally/);
  });

  it("shares always sum exactly to the amount (remainder to the last order)", () => {
    const r = allocateTripCost("100", "EQUAL_PER_ORDER", [o("a", "1", "1"), o("b", "2", "1"), o("c", "3", "1")]);
    expect(r.ok && r.shares.map((s) => s.amount)).toEqual(["33.3333", "33.3333", "33.3334"]);
    const r2 = allocateTripCost("0.01", "SALES_VALUE", [o("a", "1", "1"), o("b", "2", "1"), o("c", "3", "1")]);
    expect(r2.ok && total(r2.shares)).toBe("0.0100");
  });

  it("is stable regardless of input order", () => {
    const a = allocateTripCost("100", "EQUAL_PER_ORDER", [o("c", "3", "1"), o("a", "1", "1"), o("b", "2", "1")]);
    const b = allocateTripCost("100", "EQUAL_PER_ORDER", [o("a", "1", "1"), o("b", "2", "1"), o("c", "3", "1")]);
    expect(a).toEqual(b);
  });

  it("by sales value refuses missing value and mixed currency", () => {
    expect(allocateTripCost("10", "SALES_VALUE", [o("a", "1", "5"), o("b", "2", null)])).toMatchObject({ ok: false, reason: expect.stringMatching(/missing/) });
    expect(allocateTripCost("10", "SALES_VALUE", [o("a", "1", "5"), o("b", "2", "5", { salesCurrency: "ZWG" })])).toMatchObject({ ok: false, reason: expect.stringMatching(/Mixed currency/) });
    expect(allocateTripCost("10", "SALES_VALUE", [o("a", "1", "0"), o("b", "2", "0")])).toMatchObject({ ok: false });
  });

  it("per drop refuses a drop whose orders are priced in different currencies", () => {
    expect(allocateTripCost("10", "PER_DROP_THEN_VALUE", [o("a", "1", "5"), o("b", "1", "5", { salesCurrency: "ZWG" })])).toMatchObject({ ok: false, reason: expect.stringMatching(/Mixed currency/) });
    // ...but single-order drops in different currencies are fine (no value comparison happens).
    expect(allocateTripCost("10", "PER_DROP_THEN_VALUE", [o("a", "1", "5"), o("b", "2", "5", { salesCurrency: "ZWG" })]).ok).toBe(true);
  });

  it("by quantity only with one unit of measure", () => {
    const ok = allocateTripCost("30", "QUANTITY_SINGLE_UNIT", [o("a", "1", null, { quantity: "10" }), o("b", "2", null, { quantity: "20" })]);
    expect(ok.ok && ok.shares.map((s) => s.amount)).toEqual(["10.0000", "20.0000"]);
    expect(allocateTripCost("30", "QUANTITY_SINGLE_UNIT", [o("a", "1", null), o("b", "2", null, { unit: "PNT" })])).toMatchObject({ ok: false });
    expect(allocateTripCost("30", "QUANTITY_SINGLE_UNIT", [o("a", "1", null, { unit: null })])).toMatchObject({ ok: false });
  });

  it("refuses an empty trip", () => {
    expect(allocateTripCost("10", "EQUAL_PER_ORDER", [])).toMatchObject({ ok: false });
  });
});
