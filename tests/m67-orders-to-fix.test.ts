import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { lineProblems } from "@/lib/invoice-first/core";
import { handoverTotal, moneyOf } from "@/lib/handover/build-handover-rows";
import { firstProblem } from "@/lib/orders-to-fix";
import { bucketByDay } from "@/lib/reporting/orders-by-day";

/** Milestone 67 -- the links that open the exact place to correct, the file total, and the orders-by-day chart. */
const line = (n: number, over: object = {}) => ({ lineNumber: n, productId: "p", sapItemCodeSnapshot: null, unit: "KG", quantity: "2", unitPrice: "1.5", confirm: false, ...over });

describe("where to correct an order", () => {
  it("names every problem of a line", () => {
    expect(lineProblems(line(1))).toEqual([]);
    expect(lineProblems(line(1, { productId: null, quantity: "0", unit: " ", unitPrice: null }))).toEqual(["choose the SAP product", "enter the quantity", "enter the unit", "enter the price"]);
    expect(lineProblems(line(1, { unitPrice: "0" }))).toEqual(["enter the price"]);
  });
  it("links to the first wrong line and counts the rest", () => {
    expect(firstProblem("o1", "RECEIVED", "PO1", [line(1), line(2, { unitPrice: null }), line(3, { unit: "" })])).toEqual({ problem: "Line 2: enter the price", more: 1, href: "/orders/o1#line-2" });
  });
  it("links to the PO field and to the prices the customer wrote", () => {
    expect(firstProblem("o1", "RECEIVED", " ", [line(1)]).href).toBe("/orders/o1#order-details");
    expect(firstProblem("o1", "AWAITING_ACCEPTANCE", "PO", [line(1, { confirm: true })]).href).toBe("/orders/o1#customer-prices");
  });
});

describe("the total of the invoicing file", () => {
  it("rounds each line to the cent, as an invoice does", () => {
    expect(moneyOf("3", "0.335")).toBe("1.01");
    expect(handoverTotal([{ lineTotal: "1.01" }, { lineTotal: "0.10" }, { lineTotal: "0.20" }])).toBe("1.31");
  });
  it("is never given for part of an order", () => {
    expect(handoverTotal([{ lineTotal: "1.00" }, { lineTotal: null }])).toBeNull();
    expect(handoverTotal([])).toBeNull();
  });
});

describe("orders by day", () => {
  it("uses Harare days, keeps empty days, and never counts a missing price as zero", () => {
    const days = bucketByDay([{ at: new Date("2026-12-25T22:30:00Z"), lines: [{ quantity: 2, price: 3 }, { quantity: 5, price: null }] }], "2026-12-25", 3);
    expect(days).toEqual([{ day: "2026-12-25", orders: 0, value: 0, unpriced: 0 }, { day: "2026-12-26", orders: 1, value: 6, unpriced: 1 }, { day: "2026-12-27", orders: 0, value: 0, unpriced: 0 }]);
  });
});
