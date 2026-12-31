import { describe, expect, it } from "vitest";
import { computeContribution, contributionSteps, type ContribLineInput, type ContribOrderInput, type ContribTripInput } from "@/lib/contribution/core";
import { NO_ROUTE, buildResults, contributionWeeks, findings, knownLines, missingCosts, type Result } from "@/lib/profitability/results";
import { shortName } from "@/components/charts/echarts/theme";
import { weekStart } from "@/lib/profitability/economics";

/** Milestone 93 -- one contribution for trips, routes, customers, products and orders. */
const costed = (unitCost: string): ContribLineInput["unitCost"] => ({ status: "COSTED", unitCost, costDate: "2026-12-01" });
const line = (productId: string, quantity: string, unitPrice: string | null, cost: string | null, over: Partial<ContribLineInput> = {}): ContribLineInput => ({ productId, productName: productId, unit: "KG", quantity, unitPrice, delivered: true, rejectedQuantity: "0", disposition: { recorded: false, writtenOffQuantity: "0" }, unitCost: cost === null ? { status: "COST_NOT_LOADED" } : costed(cost), ...over });
const order = (id: string, customer: string, lines: ContribLineInput[], over: Partial<ContribOrderInput> = {}): ContribOrderInput => ({ orderId: id, reference: id.toUpperCase(), customerId: customer, customerName: customer, currency: "USD", stopKey: id, lines, ...over });
const trip = (id: string, cost: string | null, orders: ContribOrderInput[], date = "2026-12-16"): ContribTripInput => ({ tripId: id, reference: id.toUpperCase(), status: "SETTLED", date, allocationMethod: "PER_DROP_THEN_VALUE", tripCost: cost === null ? null : { total: cost, basis: "ACTUAL", breakdown: [] }, excludedCostLinesUsd: null, otherCostCurrencies: [], orders });

// Awkward on purpose: thirds of a cent, goods thrown away, an order on two trips, a product in two units.
const result = computeContribution([
  trip("t1", "10.01", [
    order("a", "shop", [line("apple", "7", "1.333", "0.777"), line("pear", "3", "2.11", "2.5", { rejectedQuantity: "1", disposition: { recorded: true, writtenOffQuantity: "1" } })]),
    order("b", "cafe", [line("apple", "1", "1.333", "0.777")]),
    order("c", "shop", [line("apple", "2", "9", "4", { unit: "BOX" })]),
  ]),
  trip("t2", "5", [order("a", "shop", [line("pear", "11", "3", "2.5")])]),
  trip("partial", "4", [order("d", "cafe", [line("apple", "10", "2", "1"), line("plum", "5", "8", null)])]),
  trip("free", null, [order("e", "cafe", [line("apple", "10", "2", "1")])]),
]);
const results = buildResults(result, [{ tripId: "t1", corridorId: "north", corridorName: "North" }, { tripId: "t2", corridorId: null, corridorName: null }]);
const sum = (rows: readonly Result[], k: "sales" | "purchase" | "thrown" | "tripCost" | "contribution") => rows.reduce((s, r) => s + r[k], 0);

describe("every table adds up to the one contribution", () => {
  const steps = contributionSteps(result.trips);
  it.each(["trips", "routes", "customers", "products", "orders"] as const)("%s", (table) => {
    const rows = results[table];
    // A cent per row at most, from rounding each row to be shown.
    const near = rows.length * 0.005 + 0.005;
    for (const [k, whole] of [["sales", steps.sales], ["purchase", steps.purchase], ["thrown", steps.writeOff], ["tripCost", steps.tripCost], ["contribution", steps.contribution]] as const)
      expect(Math.abs(sum(rows, k) - Number(whole)), `${table} ${k}`).toBeLessThanOrEqual(near);
  });
  it("gives each trip and each order the figure the trip page shows", () => {
    for (const t of result.trips.filter((x) => x.status === "COMPLETE")) expect(results.trips.find((r) => r.key === t.tripId)!.contribution).toBe(Number(t.contribution));
    for (const o of result.orders.filter((x) => ["t1", "t2"].includes(x.tripId))) expect(results.orders.find((r) => r.tripId === o.tripId && r.orderId === o.orderId)!.contribution).toBe(Number(o.contribution));
  });
});

describe("what is not known stays out, and is listed", () => {
  it("counts no line of a trip with something missing", () => {
    expect(new Set(knownLines(result).map((l) => l.tripId))).toEqual(new Set(["t1", "t2"]));
    expect(result.lines.find((l) => l.productId === "plum")).toMatchObject({ known: false, contribution: null, purchase: null });
    expect(result.lines.find((l) => l.tripId === "free")).toMatchObject({ known: false, tripShare: null, contribution: null });
  });
  it("names the product, the sales that wait for it, and the trip without a cost", () => {
    const m = missingCosts(result);
    expect(m.products).toEqual([expect.objectContaining({ product: "plum", lines: 1, trips: 1, sales: 40, reason: expect.stringMatching(/No buying cost/) })]);
    expect(m.trips).toEqual([expect.objectContaining({ tripId: "free", sales: 20, reason: "No trip cash or truck hire recorded" })]);
  });
});

describe("how results are grouped", () => {
  it("never adds two units of a product, and averages its price and cost by quantity", () => {
    expect(results.products.filter((p) => p.productId === "apple").map((p) => [p.unit, p.quantity]).sort()).toEqual([["BOX", 2], ["KG", 8]]);
    expect(results.products.find((p) => p.productId === "pear")).toMatchObject({ quantity: 14, sellsAt: 2.81, buysAt: 2.5 });
  });
  it("counts an order on two trips once for its customer, and keeps both rows", () => {
    expect(results.customers.find((c) => c.key === "shop")).toMatchObject({ orders: 2, trips: 2 });
    expect(results.orders.filter((o) => o.orderId === "a").map((o) => o.tripId).sort()).toEqual(["t1", "t2"]);
  });
  it("shows trips without a route as such, and puts the lowest first", () => {
    expect(results.routes.map((r) => r.key).sort()).toEqual([NO_ROUTE, "north"].sort());
    for (const rows of Object.values(results)) expect(rows.map((r: Result) => r.contribution)).toEqual([...rows.map((r: Result) => r.contribution)].sort((a, b) => a - b));
  });
});

describe("what to decide", () => {
  const link = (tab: string) => `/${tab}`;
  it("tells a price problem from a drop that is too small", () => {
    const r = computeContribution([trip("t", "20", [order("small", "cafe", [line("apple", "2", "3", "1")]), order("cheap", "shop", [line("pear", "100", "1", "1.5")])])]);
    const list = findings(buildResults(r, []), link);
    expect(list.find((f) => f.key === "below")).toMatchObject({ amount: 50, title: "1 product sold for less than it cost to buy" });
    expect(list.find((f) => f.key === "small")).toMatchObject({ amount: 6, title: "1 order did not pay for its share of the trip" });
    expect(list.map((f) => f.amount)).toEqual([...list.map((f) => f.amount)].sort((a, b) => b - a));
    // Without a route on the trip there is no route to blame.
    expect(list.some((f) => f.key === "routes")).toBe(false);
  });
  it("says nothing when everything earned", () => {
    expect(findings(buildResults(computeContribution([trip("t", "1", [order("a", "shop", [line("apple", "10", "3", "1")])])]), []), link)).toEqual([]);
  });
});

it("keeps the branch when a long customer name is shortened for a chart", () => {
  expect(shortName("Example Supermarkets (Pvt) Ltd - Chinhoyi North")).toBe("Example Sup… Chinhoyi North");
  expect(shortName("Short - A")).toBe("Short - A");
  expect(shortName("A very long product name without any branch in it")).toHaveLength(27);
});

it("a week without a known trip has no figure, not zero", () => {
  const weeks = contributionWeeks(result.trips.map((t) => (t.tripId === "free" ? { ...t, date: "2026-12-23" } : t)), ["2026-12-07", "2026-12-14", "2026-12-21"], weekStart);
  expect(weeks.map((w) => [w.trips, w.known, w.contribution === null])).toEqual([[0, 0, true], [3, 2, false], [1, 0, true]]);
});
