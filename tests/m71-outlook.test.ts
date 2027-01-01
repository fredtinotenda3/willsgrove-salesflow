import { describe, expect, it } from "vitest";
import { NO_CUSTOMER, addDays, customerStandings, dependence, mondayOf, oddPrices, productOutlook, salesChange, weeklyTotals, type Demand, type Sale } from "@/lib/outlook/analysis";
import { buildOutlookFindings, type OutlookFacts } from "@/lib/outlook/findings";
import { forecastWeeks, missWithin, NEXT_WEEK } from "@/lib/outlook/stats";

/** Milestone 71 -- forecasts are tested on the past, parts add up, and thin records give no advice. */
const TODAY = "2026-12-30"; // a Wednesday; the current week starts 28 December
const RULES = { oneCustomerPercent: 30, missingPercent: 15, dropPercent: 40 };
const sale = (date: string, net: number, o: Partial<Sale> = {}): Sale => ({ id: `${date}-${net}`, number: "1", date, customerId: "c1", customer: "One", net, lines: [], ...o });
const order = (date: string, quantity: number, o: Partial<Demand> & { missing?: number; value?: number | null } = {}): Demand => {
  const { missing = 0, value = quantity * 2, ...rest } = o;
  return { id: `${date}-${quantity}-${rest.customerId ?? "c1"}`, date, customerId: "c1", customer: "One", compared: true, lines: [{ product: "TOM", name: "Tomatoes", unit: "KG", quantity, value, missing, missingValue: value === null ? null : missing * 2 }], ...rest };
};
const facts = (o: Partial<OutlookFacts> = {}): OutlookFacts => ({ change: null, dependence: null, customers: [], products: [], oddPrices: [], tripCost: null, staleInvoices: null, staleOrders: null, ...o });

describe("forecast", () => {
  it("gives none below 8 weeks, or when every week is zero", () => {
    expect(forecastWeeks([1, 2, 3, 4, 5, 6, 7])).toMatchObject({ ok: false, weeks: 7 });
    expect(forecastWeeks(Array(10).fill(0))).toMatchObject({ ok: false });
  });
  it("keeps the plain average for flat weeks and is exact on them", () => {
    const f = forecastWeeks(Array(12).fill(100));
    expect(f).toMatchObject({ ok: true, method: "average4", averageMiss: 0, confidence: "MEDIUM", total: { expected: 400, low: 400, high: 400 } });
  });
  it("follows a steady rise with the line, tested on past weeks", () => {
    const f = forecastWeeks(Array.from({ length: 14 }, (_, i) => 100 + 10 * i));
    if (!f.ok) throw new Error("no forecast");
    expect(f.method).toBe("trend");
    expect(f.points.map((p) => p.expected)).toEqual([240, 250, 260, 270]);
  });
  it("is never negative, and never surer further ahead", () => {
    const f = forecastWeeks([900, 800, 650, 700, 420, 380, 200, 150, 60, 20]);
    if (!f.ok) throw new Error("no forecast");
    const widths = f.points.map((p) => p.high - p.expected);
    expect(f.points.every((p) => p.expected >= 0 && p.low >= 0 && p.low <= p.expected && p.high >= p.expected)).toBe(true);
    for (let i = 1; i < 4; i++) expect(widths[i]!).toBeGreaterThanOrEqual(widths[i - 1]! - 0.02);
  });
  it("covers about 8 in 10 weeks it has not seen", () => {
    // A fixed pseudo-random series: each week is forecast from the weeks before it and checked against the range.
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let inside = 0;
    let n = 0;
    for (let run = 0; run < 60; run++) {
      const s = Array.from({ length: 21 }, () => 500 + 300 * rand());
      const f = forecastWeeks(s.slice(0, 20));
      if (!f.ok) continue;
      n += 1;
      if (s[20]! >= f.points[0]!.low && s[20]! <= f.points[0]!.high) inside += 1;
    }
    expect(inside / n).toBeGreaterThan(0.7);
    expect(inside / n).toBeLessThan(0.97);
  });
  it("rounds the miss up", () => expect(missWithin([1, 2, 3, 4, 5], 0.8)).toBe(5));
});

describe("weeks", () => {
  it("start on Monday, leave out the running week, and count an empty week as zero", () => {
    expect(mondayOf("2026-12-27")).toBe("2026-12-21");
    expect(weeklyTotals([{ date: "2026-12-09", amount: 5 }, { date: "2026-12-21", amount: 7 }, { date: "2026-12-28", amount: 99 }], TODAY, "2026-06-01")).toEqual([{ week: "2026-12-07", amount: 5 }, { week: "2026-12-14", amount: 0 }, { week: "2026-12-21", amount: 7 }]);
  });
});

describe("why sales changed", () => {
  const line = (product: string, quantity: number, net: number) => ({ product, name: product, unit: "KG", quantity, net });
  it("splits the change into parts that add up exactly", () => {
    const c = salesChange([
      sale("2026-11-03", 130, { lines: [line("A", 100, 100), line("B", 10, 30)] }),
      sale("2026-12-08", 175, { lines: [line("A", 120, 144), line("C", 5, 31)] }),
      sale("2026-12-09", 20, { customerId: "c2", customer: "Two" }),
    ], TODAY)!;
    expect(c.parts).toEqual({ quantity: 20, price: 24, started: 31, stopped: -30, notSplit: 20 });
    expect(Object.values(c.parts).reduce((s, n) => s + n, 0)).toBeCloseTo(c.change, 2);
    expect(c.customers[0]).toMatchObject({ name: "One", change: 45 });
  });
  it("says nothing when the earlier weeks are not covered", () => expect(salesChange([sale("2026-12-08", 10)], TODAY)).toBeNull());
});

describe("customers", () => {
  const weekly = (id: string, last: string, n = 10, o = {}) => Array.from({ length: n }, (_, i) => order(addDays(last, -7 * i), 10, { customerId: id, customer: id, ...o }));
  it("calls a customer late only against its own rhythm", () => {
    const rows = customerStandings([...weekly("late", "2026-12-01"), ...weekly("fine", "2026-12-22"), ...weekly("new", "2026-12-01", 2)], [], new Map(), TODAY);
    expect(rows.map((r) => [r.name, r.standing])).toEqual([["late", "ATTENTION"], ["fine", "GOOD"], ["new", "FEW"]]);
    expect(rows[0]).toMatchObject({ usualGap: 7, daysSince: 29, overdue: true });
    expect(rows[0]!.reasons[0]).toContain("29 days");
  });
  it("shows what we did not supply, and not from lines without a price", () => {
    const rows = customerStandings([...weekly("a", "2026-12-28", 6, { missing: 3 }), ...weekly("b", "2026-12-28", 6, { missing: 3, value: null })], [], new Map(), TODAY);
    expect(rows.find((r) => r.name === "a")).toMatchObject({ missingPercent: 30, standing: "ATTENTION" });
    expect(rows.find((r) => r.name === "b")).toMatchObject({ missingPercent: null, standing: "GOOD" });
  });
  it("M97: does not take invoices without a customer for one big customer", () => {
    const d = dependence([sale("2026-12-01", 60, { customerId: null, customer: NO_CUSTOMER }), sale("2026-12-02", 30), sale("2026-12-02", 10, { customerId: "c2", customer: "Two" })], TODAY)!;
    expect([d.net, d.unmatched, d.customers, d.top[0]!.share]).toEqual([100, 60, 2, 30]);
    expect(dependence([sale("2026-12-01", 60, { customerId: null, customer: NO_CUSTOMER })], TODAY)).toBeNull();
  });
  it("measures dependence", () => {
    const d = dependence([sale("2026-12-01", 75), sale("2026-12-02", 25, { customerId: "c2", customer: "Two" })], TODAY)!;
    expect(d).toMatchObject({ customers: 2, likeEqual: 1.6 });
    expect(d.top[0]).toMatchObject({ name: "One", share: 75 });
  });
});

describe("products and prices", () => {
  const history = Array.from({ length: 12 }, (_, i) => order(addDays("2026-12-22", -7 * i), 100, { missing: 20 }));
  it("forecasts next week's order and the usual shortage", () => {
    const [p] = productOutlook(history, TODAY, "2026-07-01");
    expect(p).toMatchObject({ name: "Tomatoes", missingRate: 0.2, expectedMissing: 20, price: 2, missingValue: 40 });
    expect(p!.forecast.ok && p!.forecast.points[NEXT_WEEK]!.expected).toBe(100);
  });
  it("leaves out a product nobody orders any more, and gives no shortage on two compared orders", () => {
    expect(productOutlook(history.map((o) => ({ ...o, date: addDays(o.date, -60) })), TODAY, "2026-07-01")).toEqual([]);
    expect(productOutlook(history.map((o, i) => ({ ...o, compared: i < 2 })), TODAY, "2026-07-01")[0]).toMatchObject({ missingRate: null, expectedMissing: null });
  });
  it("flags a price far from usual and leaves ordinary moves alone", () => {
    const at = (date: string, price: number, id: string) => sale(date, price * 10, { id, number: id, lines: [{ product: "TOM", name: "Tomatoes", unit: "KG", quantity: 10, net: price * 10 }] });
    const past = Array.from({ length: 10 }, (_, i) => at(addDays("2026-12-10", -5 * i), i % 2 ? 1 : 1.1, `p${i}`));
    expect(oddPrices([...past, at("2026-12-28", 0.1, "typo"), at("2026-12-28", 1.2, "ok")], TODAY).map((o) => o.invoice)).toEqual(["typo"]);
    expect(oddPrices([...past.slice(0, 5), at("2026-12-28", 0.1, "typo")], TODAY)).toEqual([]);
  });
});

describe("advice", () => {
  const history = Array.from({ length: 12 }, (_, i) => order(addDays("2026-12-22", -7 * i), 100, { missing: 20 }));
  it("explains itself: calculation, assumptions, confidence, action", () => {
    const { findings } = buildOutlookFindings(facts({ products: productOutlook(history, TODAY, "2026-07-01") }), RULES);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ key: "buy-more:TOM|KG", reportId: "business-outlook", responsibleFunction: "PURCHASING", basis: { kind: "FORECAST" } });
    expect(findings[0]!.basis!.assumptions.length).toBeGreaterThan(0);
    expect(findings[0]!.businessImpact).toContain("$40.00");
  });
  it("gives no advice on old records, and says why", () => {
    const r = buildOutlookFindings(facts({ staleInvoices: "The last invoice is old." }), RULES);
    expect(r.findings).toEqual([]);
    expect(r.insufficientEvidence).toContain("The last invoice is old.");
  });
  it("follows the setting for one large customer, and not for an only customer", () => {
    const d = dependence([sale("2026-12-01", 75), sale("2026-12-02", 25, { customerId: "c2", customer: "Two" })], TODAY);
    expect(buildOutlookFindings(facts({ dependence: d }), RULES).findings.map((f) => f.key)).toEqual(["one-customer-share"]);
    expect(buildOutlookFindings(facts({ dependence: d }), { ...RULES, oneCustomerPercent: 80 }).findings).toEqual([]);
    expect(buildOutlookFindings(facts({ dependence: dependence([sale("2026-12-01", 75)], TODAY) }), RULES).findings).toEqual([]);
  });
});
