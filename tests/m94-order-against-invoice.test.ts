import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { REASONS, buildOrderReport, reportFindings, type Group, type ReportLine, type UnlinkedLine } from "@/lib/insights/report-core";
import { parseReportFilters } from "@/lib/insights/report";
import { orderReportSheets } from "@/lib/insights/sheets";

/** Milestone 94 -- every dollar between an order and its invoice has one reason. */
const F = { from: "2026-12-01", to: "2026-12-14", currency: "USD" };
const line = (over: Partial<ReportLine> = {}): ReportLine => ({ orderId: "o1", reference: "ORD-1", po: "1", day: "2026-12-02", customerId: "c1", customer: "Shop", compared: true, invoices: ["100"], productId: "apples", product: "Apples", unit: "KG", ordered: "10", price: "2", invoiced: "10", invoicedValue: "20", sameUnit: true, lost: "0", note: null, ...over });
const unlinked: UnlinkedLine = { orderId: "o1", reference: "ORD-1", customerId: "c1", customer: "Shop", invoice: "100", product: "Lemons", unit: "KG", quantity: "3", value: "9" };
// One of everything, with awkward cents.
const lines = [
  line(),
  line({ productId: "bananas", product: "Bananas", invoiced: "6", invoicedValue: "12", lost: "8" }),
  line({ productId: "onions", product: "Onions", invoiced: "0", invoicedValue: "0", note: "Customer asked for less" }),
  line({ productId: "mango", product: "Mango", invoiced: "12", invoicedValue: "24" }),
  line({ productId: "carrots", product: "Carrots", price: "1.333", invoicedValue: "11.01" }),
  line({ productId: "melon", product: "Melon", sameUnit: false, invoiced: "4", invoicedValue: "18" }),
  line({ productId: "kiwi", product: "Kiwi", price: null, invoicedValue: "7" }),
  line({ orderId: "o2", reference: "ORD-2", customerId: "c2", customer: "Cafe", day: "2026-12-09", compared: false, invoices: [], invoiced: "0", invoicedValue: "0" }),
  // An invoice is here, nobody compared it yet: still waiting, for the rest.
  line({ orderId: "o3", reference: "ORD-3", customerId: "c2", customer: "Cafe", day: "2026-12-10", compared: false, invoiced: "4", invoicedValue: "8" }),
];
const r = buildOrderReport(lines, [unlinked], F);
const partSum = (g: Group) => REASONS.reduce((s, k) => s + (g.parts[k] ?? 0), 0);

describe("the way from order to invoice", () => {
  it("adds up for the total, every product, customer and order", () => {
    for (const g of [r.totals, ...r.products, ...r.customers, ...r.orders]) {
      expect(g.ordered + partSum(g), g.label).toBeCloseTo(g.invoiced, 1);
      expect(g.ordered + g.waiting + g.difference, g.label).toBeCloseTo(g.invoiced, 1);
    }
    for (const rows of [r.products, r.customers, r.orders]) for (const k of ["ordered", "invoiced", "waiting", "difference", "lost"] as const) expect(rows.reduce((s, x) => s + x[k], 0), k).toBeCloseTo(r.totals[k], 1);
  });
  it("gives each amount its own reason", () => {
    expect(r.totals.parts).toEqual({ waiting: -32, lost: -8, short: -20, extra: 4, price: -2.32, unit: -2, noPrice: 7 });
    expect(r.totals).toMatchObject({ orders: 3, compared: 1, waitingOrders: 2 });
  });
  it("lists a line once with all its reasons, and leaves out what matches", () => {
    expect(r.lines.map((l) => [l.product, l.reasons])).toEqual(expect.arrayContaining([["Bananas", ["lost"]], ["Onions", ["short"]], ["Kiwi", ["noPrice"]]]));
    expect(r.lines.some((l) => l.orderId === "o1" && l.product === "Apples")).toBe(false);
  });
  it("does not call SAP's rounding to the cent another price, and still adds up", () => {
    const x = buildOrderReport([line({ ordered: "7", invoiced: "7", price: "1.333", invoicedValue: "9.31" })], [], F);
    expect([x.lines.length, x.totals.ordered, x.totals.invoiced]).toEqual([0, 9.33, 9.31]);
  });
  it("tells a lost sale at another price from the order price", () => {
    // 4 short, recorded lost at 2.50 each while the order says 2.00: lost sales says 10, so this page does too.
    const x = buildOrderReport([line({ invoiced: "6", invoicedValue: "12", lost: "10" })], [], F);
    expect(x.totals).toMatchObject({ lost: 10, parts: { lost: -10, short: 2 }, difference: -8 });
  });
  it("an order invoiced for more than it says is not waiting, even before it is compared", () => {
    const x = buildOrderReport([line({ compared: false, invoiced: "12", invoicedValue: "24" })], [], F);
    expect(x.totals.parts).toEqual({ extra: 4 });
  });
});

describe("what is shown beside it", () => {
  it("never adds an invoice line that is not on the order", () => {
    expect([r.unlinkedValue, r.totals.invoiced]).toEqual([9, 100.01]);
  });
  it("counts supplied only on compared orders", () => {
    // 8 lost of the 113.33 ordered on the compared order; the two orders that wait are not in it.
    expect(r.totals.supplied).toBe(92.9);
    expect(r.customers.find((c) => c.key === "c2")!.supplied).toBeNull();
  });
  it("the bars add up to the orders and end where the orders do", () => {
    const { points, totals } = r.sales;
    expect(points).toHaveLength(14);
    for (const p of [...points, totals]) expect(p.invoiced + p.lost + p.waiting + p.other).toBeCloseTo(p.ordered, 1);
    expect(totals).toMatchObject({ orders: 3, ordered: r.totals.ordered, invoiced: r.totals.invoiced, waiting: 32, lost: 8 });
  });
  it("Excel has the same totals", () => {
    const summary = orderReportSheets(r, F)[0]!.rows;
    expect(summary.find((x) => x[0] === "Ordered")![1]).toBe(r.totals.ordered);
    expect(summary.find((x) => x[0] === "Invoiced")![1]).toBe(r.totals.invoiced);
  });
});

describe("what to correct", () => {
  const link = (tab: string) => `/${tab}`;
  it("keeps too low and too high apart, so that they cannot hide each other", () => {
    const x = buildOrderReport([line({ invoicedValue: "15" }), line({ productId: "b", product: "Bananas", invoicedValue: "25" })], [], F);
    expect(x.totals.parts.price ?? 0).toBe(0);
    expect(reportFindings(x, link, "/lost").map((f) => [f.key, f.amount]).sort()).toEqual([["high", 5], ["low", 5]]);
  });
  it("names an order that has its invoice but is not compared", () => {
    expect(reportFindings(r, link, "/lost").find((f) => f.key === "here")).toMatchObject({ title: "1 order with an invoice but not compared", amount: 20 });
  });
  it("says nothing when everything matches", () => expect(reportFindings(buildOrderReport([line()], [], F), link, "/lost")).toEqual([]));
});

it("the address bar cannot ask for junk, a year too many or the dates the wrong way round", () => {
  const ask = (q: Record<string, string>) => parseReportFilters((k) => q[k], new Date("2026-12-25T23:00:00Z"));
  expect(ask({ from: "x", currency: "EUR", customer: "../x" })).toEqual({ from: "2026-11-27", to: "2026-12-26", currency: "USD", customerId: null, productId: null });
  expect(ask({ from: "2026-12-10", to: "2026-12-01" })).toMatchObject({ from: "2026-12-01", to: "2026-12-10" });
  expect(ask({ from: "2020-01-01", to: "2026-12-31" }).from).toBe("2025-12-31");
});
