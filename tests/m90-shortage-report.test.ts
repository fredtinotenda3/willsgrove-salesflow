import { describe, expect, it } from "vitest";
import { buildShortageReport, productsForShare, shortageFindings, type ShortageLine } from "@/lib/lost-sales/shortage-report";

/** Milestone 90: lost sales measured against everything asked for, in money, with parts that add up. */
let n = 0;
const line = (x: Partial<ShortageLine>): ShortageLine => ({ orderId: `o${++n}`, reference: `ORD-${n}`, day: "2026-12-28", customerId: "a", customer: "Shop A", productId: "p1", sapItemCode: "C1", product: "Carrots", unit: "PKT", ordered: 10, price: 2, short: 0, shortPrice: null, ...x });
const f = { from: "2026-12-26", to: "2026-12-30", period: "day" as const };
const money = (v: number) => `$${v.toFixed(2)}`;

describe("M90 lost sales report", () => {
  it("measures the loss against every line asked for, not only the short ones", () => {
    const { totals } = buildShortageReport([line({ orderId: "x", short: 5 }), line({ orderId: "x", product: "Kale", sapItemCode: "C2", price: 8 })], f);
    expect([totals.asked, totals.lost, totals.lostPercent, totals.orders, totals.ordersShort]).toEqual([100, 10, 10, 1, 1]);
  });

  const lines = [
    line({ orderId: "1", short: 10 }),
    line({ orderId: "1", product: "Kale", sapItemCode: "C2", unit: "KG", price: 5, short: 4 }),
    line({ orderId: "2", day: "2026-12-29", customerId: "b", customer: "Shop B", short: 2, shortPrice: 3 }),
    line({ orderId: "3", day: "2026-12-30", customerId: "b", customer: "Shop B", short: 1 }),
    line({ orderId: "3", day: "2026-12-30", customerId: "b", customer: "Shop B", product: "Mint", sapItemCode: null, productId: null, price: null, short: 1 }),
    line({ orderId: "0", day: "2026-12-20", short: 5 }),
  ];
  const r = buildShortageReport(lines, f);

  it("adds up by product, customer, day and line", () => {
    expect(r.totals.lost).toBe(48);
    for (const part of [r.products, r.customers, r.points]) expect(part.reduce((s, x) => s + x.lost, 0)).toBeCloseTo(48);
    expect(r.lines.reduce((s, l) => s + (l.lost ?? 0), 0)).toBeCloseTo(48);
    expect(r.products.at(-1)!.running).toBe(100);
  });
  it("uses the price the shortage was recorded at, and says so when there is none", () => {
    expect(r.lines.find((l) => l.reference === lines[2]!.reference)!.lost).toBe(6);
    expect([r.totals.unpriced, r.lines.at(-1)!.lost]).toEqual([1, null]);
  });
  it("keeps every day, the empty ones too, and leaves the earlier period to the comparison", () => {
    expect(r.points.map((p) => p.orders)).toEqual([0, 0, 1, 1, 1]);
    expect(r.points[0]!.lostPercent).toBeNull();
    expect([r.before.lost, r.before.orders]).toEqual([10, 1]);
  });
  it("separates lines with nothing supplied from lines supplied in part", () => expect(r.totals.nothingSupplied).toBe(20));
  it("never adds the same product in two units", () => {
    const two = buildShortageReport([line({ short: 1 }), line({ short: 1, unit: "KG" }), line({ short: 1, unit: "pkt" })], f);
    expect(two.products.map((p) => [p.unit, p.short])).toEqual([["PKT", 2], ["KG", 1]]);
  });
  it("shows the heat map only with three or more dates, and tells supplied from not ordered", () => {
    expect(r.heat!.columns).toHaveLength(3);
    expect(r.heat!.rows.find((x) => x.product === "Kale")!.cells.map((c) => [c.lost, c.ordered])).toEqual([[20, true], [0, false], [0, false]]);
    expect(buildShortageReport(lines.slice(0, 3), f).heat).toBeNull();
  });
  it("counts how few products make half the loss, and writes only what the figures show", () => {
    expect(productsForShare(r.products, 50)).toBe(1);
    const says = shortageFindings(r, money);
    expect(says).toEqual(["One product makes half of the loss. Start with Carrots.", "42% of the loss is lines where nothing at all was supplied; the rest was supplied in part.", "1 product was short on 3 or more orders, worth $28.00.", "Shop A went short the most: $40.00, 57.1% of what it asked for."]);
    expect(shortageFindings(buildShortageReport([line({})], f), money)).toEqual([]);
  });
});
