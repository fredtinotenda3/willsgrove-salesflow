import { describe, expect, it } from "vitest";
import { buildInvoiceRows, buildTripVisual, costGroupOf, waterfallBars } from "@/lib/contribution/trip-visual";
import type { OrderContribution, TripContribution } from "@/lib/contribution/core";

const trip = (over: Partial<TripContribution> = {}) =>
  ({ status: "COMPLETE", tsp: "1000.00", tppCosted: "600.00", writeOff: "0.00", tripCost: "200.00", contribution: "200.00", costBreakdown: [{ label: "Fuel", amount: "120.00" }, { label: "Tolls", amount: "20.00" }, { label: "Driver allowance", amount: "40.00" }, { label: "Assistant allowance", amount: "20.00" }], ...over }) as TripContribution;

describe("M26 trip profit visual", () => {
  it("groups cost lines and ends at contribution = TSP - TPP - costs", () => {
    const v = buildTripVisual(trip())!;
    expect(v.costGroups.map((g) => [g.key, g.amount])).toEqual([["fuel", 120], ["tolls", 20], ["allowance", 60]]);
    expect(v.steps.map((s) => s.key)).toEqual(["tsp", "tpp", "fuel", "tolls", "allowance", "net"]);
    expect(v.tsp - v.tpp - v.tripCost).toBe(v.net);
  });
  it("puts an unexplained part of the trip cost under Other so the groups add up", () => {
    const v = buildTripVisual(trip({ tripCost: "230.00", contribution: "170.00" }))!;
    expect(v.costGroups.reduce((s, g) => s + g.amount, 0)).toBeCloseTo(230, 2);
    expect(v.costGroups.at(-1)?.key).toBe("other");
  });
  it("draws nothing when the result is partial or not computed", () => {
    expect(buildTripVisual(trip({ status: "PARTIAL" }))).toBeNull();
    expect(buildTripVisual(trip({ status: "NOT_COMPUTED", contribution: null }))).toBeNull();
  });
  it("shows written-off goods as a step only when there are some", () => {
    expect(buildTripVisual(trip({ writeOff: "10.00", contribution: "190.00" }))!.steps.map((s) => s.key)).toContain("writeoff");
  });
  it("waterfall bars descend from sales and the result stands on zero", () => {
    const bars = waterfallBars(buildTripVisual(trip())!.steps);
    expect(bars[0]).toMatchObject({ from: 0, to: 1000 });
    expect(bars[1]).toMatchObject({ from: 1000, to: 400 });
    expect(bars.at(-2)!.to).toBe(200);
    expect(bars.at(-1)).toMatchObject({ from: 0, to: 200 });
  });
  it("classifies cost labels", () => {
    expect(costGroupOf("Fuel (company account)")).toBe("fuel");
    expect(costGroupOf("Tolls")).toBe("tolls");
    expect(costGroupOf("Assistant allowance")).toBe("allowance");
    expect(costGroupOf("Loading labour")).toBe("other");
  });
  it("builds one row per complete order, numbering drops by first appearance", () => {
    const o = (id: string, stop: string, status = "COMPLETE") => ({ orderId: id, reference: `ORD-${id}`, customerName: `C${stop}`, stopKey: stop, status, tsp: "300.00", tpp: "180.00", writeOff: "0.00", tripShare: "40.00", contribution: "80.00" }) as unknown as OrderContribution;
    const rows = buildInvoiceRows([o("a", "s1"), o("b", "s1"), o("c", "s2"), o("d", "s3", "PARTIAL")], new Map([["a", ["INV-1"]]]));
    expect(rows.map((r) => [r.orderId, r.drop, r.invoice, r.margin])).toEqual([["a", 1, "INV-1", 120], ["b", 1, "no invoice yet", 120], ["c", 2, "no invoice yet", 120]]);
  });
});
