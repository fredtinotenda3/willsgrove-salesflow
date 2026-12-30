import { describe, expect, it } from "vitest";
import { invoiceOrderList } from "@/lib/invoice-reconciliation/display";

const a = { id: "a", reference: "ORD-A" };
const b = { id: "b", reference: "ORD-B" };

describe("M83 the orders an invoice is on", () => {
  it("is one order while some of its lines are still unmatched", () => expect(invoiceOrderList(a, [a, null, a])).toEqual([a]));
  it("shows the chosen order before any line is matched", () => expect(invoiceOrderList(a, [null])).toEqual([a]));
  it("lists each order once when it really is on several", () => expect(invoiceOrderList(null, [a, b, a, null])).toEqual([a, b]));
  it("is empty when it is on none", () => expect(invoiceOrderList(null, [null])).toEqual([]));
});
