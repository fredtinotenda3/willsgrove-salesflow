import { describe, expect, it } from "vitest";
import { buildClaimsReport, buildReturnsReport, lossFindings, type ClaimFact, type DeliveredLine } from "@/lib/lost-sales/loss-core";
import { lossSheets } from "@/lib/lost-sales/loss-sheets";
import { lostSalesLink } from "@/lib/lost-sales/old-link";

/** Milestone 95: claims and returned goods, in parts that add up, never mixed with each other or with lost sales. */
const claim = (x: Partial<ClaimFact> & { id: string }): ClaimFact => ({
  reference: `CLM-${x.id}`, customerId: "a", customer: "Shop A", day: "2026-12-10", status: "OPEN", document: "Invoice 1",
  lines: [{ productKey: "C1", product: "Carrots", reason: "Damaged", claimed: "100" }], approved: "0", credited: "0", resolvedDay: null, ...x,
});
const f = { from: "2026-12-01", to: "2026-12-31", today: "2027-01-01" };
const claims = [
  claim({ id: "open", day: "2026-12-30" }),
  claim({ id: "rejected", status: "REJECTED", approved: "50", resolvedDay: "2026-12-12" }),
  claim({ id: "resolved", status: "RESOLVED", approved: "80", credited: "60", resolvedDay: "2026-12-14", customerId: "b", customer: "Shop B" }),
  claim({ id: "old", day: "2026-11-01", lines: [{ productKey: "K", product: "Kale", reason: "Wrong price", claimed: "30.10" }, { productKey: "L", product: "Leek", reason: "Wrong price", claimed: null }] }),
  claim({ id: "gone", day: "2026-10-01", status: "CLOSED", approved: "10", credited: "10", resolvedDay: "2026-10-02" }),
];

describe("M95 claims", () => {
  const r = buildClaimsReport(claims, f);
  it("splits what was claimed in the period into parts that add up", () => {
    expect(r.raised).toMatchObject({ claims: 3, claimed: 300, rejected: 100, settledWithout: 40, open: 100, credited: 60, days: 3, settled: 2 });
    expect(r.raised.claimed - r.raised.rejected - r.raised.settledWithout - r.raised.open).toBe(r.raised.credited);
  });
  it("counts every open claim now, whatever its date, each in one age", () => {
    expect([r.now.claims, r.now.claimed, r.now.oldest]).toEqual([2, 130.1, 61]);
    expect(r.now.ages.map((a) => a.claims)).toEqual([1, 0, 1]);
    const age = (day: string) => buildClaimsReport([claim({ id: "x", day })], f).now.ages.findIndex((a) => a.claims === 1);
    expect([age("2026-12-25"), age("2026-12-24"), age("2026-12-02"), age("2026-12-01")]).toEqual([0, 1, 1, 2]);
  });
  it("owes only what was approved and not credited, and nothing on a rejected claim", () => {
    expect([r.now.owed, r.now.owedClaims]).toEqual([20, 1]);
  });
  it("lists only claims of the period, open or owed, and ranks only the period", () => {
    expect(r.rows.map((x) => x.id).sort()).toEqual(["old", "open", "rejected", "resolved"]);
    expect(r.reasons).toEqual([{ key: "Damaged", label: "Damaged", value: 300, count: 3 }]);
    expect(r.customers.map((c) => [c.label, c.value])).toEqual([["Shop A", 200], ["Shop B", 100]]);
  });
  it("says when a claimed line has no price instead of calling it zero", () => expect(r.rows.find((x) => x.id === "old")).toMatchObject({ claimed: 30.1, unpriced: 1 }));
});

const line = (x: Partial<DeliveredLine> & { id: string }): DeliveredLine => ({
  orderId: "o", reference: "ORD-1", day: "2026-12-10", customerId: "a", customer: "Shop A", productId: "p", productKey: "p|KG", product: "Kale", unit: "KG",
  accepted: "10", rejected: "0", price: "2", reason: "Damaged", recorded: false, thrown: "0", claim: null, ...x,
});
const delivered = [
  line({ id: "1" }),
  line({ id: "2", accepted: "6", rejected: "4", recorded: true, thrown: "3", cost: "1.50" }),
  line({ id: "3", accepted: "5", rejected: "5", recorded: true, customerId: "b", customer: "Shop B" }),
  line({ id: "4", accepted: "0", rejected: "10" }),
  line({ id: "5", rejected: "1", recorded: true, thrown: "1", price: null, cost: null }),
];

describe("M95 returned goods", () => {
  const r = buildReturnsReport(delivered, true);
  it("splits what came back into stock, thrown away and not recorded", () => {
    expect([r.lines, r.back, r.stock, r.thrown, r.unknown]).toEqual([4, 38, 12, 6, 20]);
    expect(r.stock + r.thrown + r.unknown).toBe(r.back);
    expect([r.unknownLines, r.thrownLines, r.unpriced, r.percent]).toEqual([1, 2, 1, 47.5]);
  });
  it("counts as a loss only what was thrown away, at purchase cost, and names what has no cost", () => {
    expect([r.loss, r.lossUnknown]).toEqual([4.5, 1]);
    expect(r.rows.find((x) => x.id === "4")).toMatchObject({ outcome: "unknown", loss: null });
  });
  it("never gives a cost to somebody who may not see it", () => {
    const hidden = buildReturnsReport(delivered, false);
    expect(hidden.loss).toBeNull();
    expect(hidden.rows.every((x) => x.loss === null)).toBe(true);
    const sheets = lossSheets({ shortage: null, claims: null, returns: { ...hidden, truncated: false, olderDamaged: 0 }, credits: null, failed: [] }, { from: f.from, to: f.to, currency: "USD" });
    expect(JSON.stringify(sheets)).not.toMatch(/purchase cost/i);
  });
  it("shares each customer's returns over its own deliveries", () => expect(r.customers.map((c) => [c.label, c.value, c.percent])).toEqual([["Shop A", 28, 46.7], ["Shop B", 10, 50]]));
  it("leaves the share unknown when nothing was delivered", () => expect(buildReturnsReport([], true)).toMatchObject({ lines: 0, percent: null, loss: 0 }));
});

describe("M95 what to decide", () => {
  const link = (tab: string, extra = {}) => `${tab}${JSON.stringify(extra)}`;
  it("puts the most money first and has nothing to say about nothing", () => {
    const out = lossFindings(null, buildClaimsReport(claims, f), buildReturnsReport(delivered, true), { notes: 2, amount: 90, unlinked: 1, unlinkedAmount: 25 }, link);
    expect(out.map((x) => [x.key, x.amount])).toEqual([["late", 30.1], ["credits", 25], ["owed", 20], ["unknown", 20], ["thrown", 4.5]]);
    expect(lossFindings(null, buildClaimsReport([], f), buildReturnsReport([], true), null, link)).toEqual([]);
  });
});

describe("M95 old addresses", () => {
  it("keeps dates and filters, and drops anything unknown", () => {
    expect(lostSalesLink("returns", { from: "2026-12-01", to: ["2026-12-31", "x"], evil: "//x" })).toBe("/lost-sales?tab=returns&from=2026-12-01&to=2026-12-31");
    expect(lostSalesLink("overview", { dateFrom: "2026-12-01", customerId: "c1", productId: "p1" })).toBe("/lost-sales?tab=overview&from=2026-12-01&customer=c1&product=p1");
  });
});
