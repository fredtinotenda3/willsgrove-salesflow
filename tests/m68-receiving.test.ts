import { describe, expect, it } from "vitest";
import { claimStatusForCustomer, confirmDeliverySchema, lineProblem, raiseClaimSchema, RECEIPT_REASONS } from "@/lib/portal/receiving-core";
import { mapRejectionReasonToCategory } from "@/lib/invoice-claims/delivery-claim-core";
import { buildTrend, type TrendOrder } from "@/lib/reporting/order-vs-invoice";
import { aggregateShortfall, mostUnavailable, type ShortfallLine } from "@/lib/reporting/supply-shortfall-core";

describe("M68 what a customer may say about a delivery", () => {
  it("offers only reasons the claims module knows, and never the price claim as a quantity reason", () => {
    expect(RECEIPT_REASONS).toHaveLength(7);
    for (const r of RECEIPT_REASONS) expect(mapRejectionReasonToCategory(r.value)).not.toBeNull();
    expect(RECEIPT_REASONS.map((r) => mapRejectionReasonToCategory(r.value))).not.toContain("PRICING_DISPUTE");
  });
  it("checks a line the same way on the form and the server", () => {
    const reason = RECEIPT_REASONS[0]!.value;
    expect(lineProblem({ problemQuantity: "" }, "10")).toBeNull();
    expect(lineProblem({ problemQuantity: "3", reason }, "10")).toBeNull();
    expect(lineProblem({ problemQuantity: "3" }, "10")).toMatch(/what was wrong/);
    expect(lineProblem({ problemQuantity: "0", reason }, "10")).toMatch(/how many/);
    expect(lineProblem({ problemQuantity: "11", reason }, "10")).toMatch(/more than 10/);
    expect(lineProblem({ problemQuantity: "-1", reason }, "10")).toMatch(/number/);
    expect(lineProblem({ problemQuantity: "0", expectedPrice: "1.5" }, "10", "2")).toBeNull();
    expect(lineProblem({ problemQuantity: "0", expectedPrice: "2" }, "10", "2")).toMatch(/below/);
    expect(lineProblem({ problemQuantity: "10", reason, expectedPrice: "1" }, "10", "2")).toMatch(/nothing was kept/);
  });
  it("refuses unknown reasons and malformed numbers at the door", () => {
    expect(confirmDeliverySchema.safeParse({ lines: [{ dispatchLineId: "a", problemQuantity: "1", reason: "Because" }] }).success).toBe(false);
    expect(confirmDeliverySchema.safeParse({ lines: [{ dispatchLineId: "a", problemQuantity: "1e3" }] }).success).toBe(false);
    expect(raiseClaimSchema.safeParse({ key: "x", lines: [] }).success).toBe(false);
  });
  it("does not show staff wording for a claim's status", () => {
    expect(claimStatusForCustomer("AWAITING_INTERNAL_ACTION").label).toBe("Willsgrove is checking");
    expect(claimStatusForCustomer("REJECTED").tone).toBe("bad");
  });
});

describe("M68 ordered against invoiced", () => {
  const f = { dateFrom: "2026-12-01", dateTo: "2026-12-03", period: "day" as const, currency: "USD" };
  const order = (over: Partial<TrendOrder> = {}): TrendOrder => ({ at: new Date("2026-12-01T10:00:00Z"), compared: true, lines: [{ quantity: 10, price: 2, invoiced: 15 }], ...over });
  it("keeps empty days, separates waiting from not invoiced, and counts unpriced lines without guessing", () => {
    const t = buildTrend([order(), order({ compared: false, lines: [{ quantity: 5, price: 2, invoiced: 0 }, { quantity: 4, price: null, invoiced: 0 }] })], f);
    expect(t.points).toHaveLength(3);
    expect(t.points[0]).toMatchObject({ orders: 2, ordered: 30, invoiced: 15, waiting: 10, unpriced: 1 });
    expect(t.points[1]).toMatchObject({ orders: 0, ordered: 0 });
    expect(t.totals).toMatchObject({ ordered: 30, invoiced: 15, waiting: 10 });
  });
  it("puts an order taken after midnight in Harare on that day", () => {
    expect(buildTrend([order({ at: new Date("2026-12-01T22:30:00Z") })], f).points[1]!.orders).toBe(1);
  });
});

describe("M68 most unavailable products", () => {
  const line = (over: Partial<ShortfallLine> = {}): ShortfallLine => ({ compared: true, sapItemCode: "A", productId: "p", description: "Apples", unit: "KG", currency: "USD", quantity: 10, unitPrice: 2, invoiceLines: [], shortages: [{ quantity: 5, unitPrice: null }], orderId: "o1", customerId: "c1", unitCost: 1.5, ...over });
  it("ranks by share, but a product asked for once never leads", () => {
    const rows = aggregateShortfall([
      line(), line({ orderId: "o2", shortages: [] }), line({ orderId: "o3", customerId: "c2" }), line({ orderId: "o4", compared: false, shortages: [] }),
      line({ sapItemCode: "B", description: "Beans", quantity: 1, shortages: [{ quantity: 1, unitPrice: null }] }),
    ]).rows;
    const [a, b] = mostUnavailable(rows, []);
    // 10 of the 30 kg on compared orders; the order that is not compared yet is not in the share.
    expect(a).toMatchObject({ name: "Apples", requested: 30, unavailable: 10, ordersShort: 2, ordersCompared: 3, customersShort: 2, lostValue: 20, lostMargin: 5, enough: true, change: null });
    expect(b).toMatchObject({ name: "Beans", rate: 1, enough: false });
  });
  it("gives no lost margin when a cost is missing, and compares with the earlier period only when it has enough orders", () => {
    const now = aggregateShortfall(["o1", "o2", "o3"].map((orderId) => line({ orderId, unitCost: orderId === "o2" ? null : 1.5 }))).rows;
    const before = aggregateShortfall(["o1", "o2", "o3"].map((orderId) => line({ orderId, shortages: [{ quantity: 2, unitPrice: null }] }))).rows;
    expect(mostUnavailable(now, before)[0]).toMatchObject({ lostMargin: null, change: 30 });
    expect(mostUnavailable(now, before.map((r) => ({ ...r, ordersCompared: 2 })))[0]!.change).toBeNull();
  });
});
