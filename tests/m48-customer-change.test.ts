import { describe, expect, it } from "vitest";
import {
  addressFromLocation,
  checkCurrency,
  diffLinePrices,
  finalLinePrices,
  mayChangeCustomer,
  previewWarnings,
  sapLocksCustomer,
  validateReason,
} from "@/lib/order-customer-change-core";

describe("M48 change customer -- rules", () => {
  it("lets managers and admins change any order, a salesperson only their own", () => {
    expect(mayChangeCustomer("SALES_MANAGER", "u1", "u2", false)).toBe(true);
    expect(mayChangeCustomer("ADMINISTRATOR", "u1", "u2", false)).toBe(true);
    expect(mayChangeCustomer("SALESPERSON", "u1", "u1", false)).toBe(true);
    expect(mayChangeCustomer("SALESPERSON", "u1", "u2", false)).toBe(false);
    expect(mayChangeCustomer("SOMETHING_ELSE", "u1", "u1", false)).toBe(false);
  });

  it("locks the customer once SAP has, or may have, the order", () => {
    expect(sapLocksCustomer({ handedToSapAt: null, integrationStatus: null })).toBe(false);
    expect(sapLocksCustomer({ handedToSapAt: null, integrationStatus: "FAILED" })).toBe(false);
    for (const s of ["PENDING", "PROCESSING", "SUCCEEDED", "UNCERTAIN"]) expect(sapLocksCustomer({ handedToSapAt: null, integrationStatus: s })).toBe(true);
    expect(sapLocksCustomer({ handedToSapAt: "2026-12-01T00:00:00Z", integrationStatus: null })).toBe(true);
  });

  it("never mixes currencies", () => {
    expect(checkCurrency("USD", "USD")).toEqual({ ok: true, note: null });
    expect(checkCurrency("USD", "ZWG").ok).toBe(false);
    const unknown = checkCurrency("USD", null);
    expect(unknown.ok && unknown.note).toContain("stays in USD");
  });

  it("requires a real reason", () => {
    expect(validateReason("wrong")).toMatchObject({ ok: false });
    expect(validateReason("   ")).toMatchObject({ ok: false });
    expect(validateReason("x".repeat(501))).toMatchObject({ ok: false });
    expect(validateReason("  PO was for Borrowdale, not Avondale ")).toEqual({ ok: true, reason: "PO was for Borrowdale, not Avondale" });
  });

  it("diffs prices and keeps them unless re-pricing is chosen", () => {
    const lines = [
      { id: "a", lineNumber: 1, description: "Tomatoes", productId: "p1", currentPrice: "4.0000" },
      { id: "b", lineNumber: 2, description: "Onions", productId: "p2", currentPrice: "2.00" },
      { id: "c", lineNumber: 3, description: "Kale", productId: "p3", currentPrice: "1.00" },
      { id: "d", lineNumber: 4, description: "Typed item", productId: null, currentPrice: "9.00" },
    ];
    const diffs = diffLinePrices(lines, new Map([["p1", "4.00"], ["p2", "2.50"]]));
    expect(diffs.map((d) => d.kind)).toEqual(["same", "different", "no-new-price", "no-product"]);
    expect(finalLinePrices(diffs, false)).toEqual([]);
    expect(finalLinePrices(diffs, true)).toEqual([{ id: "b", from: "2.00", to: "2.50" }]);
  });

  it("builds the delivery address from a location", () => {
    expect(addressFromLocation({ label: "Main", addressLine1: "12 Sam Nujoma St", addressLine2: null, city: "Harare", province: " " })).toBe("12 Sam Nujoma St, Harare");
  });

  it("always asks for an assembly-form reprint and names what intake will learn", () => {
    const w = previewWarnings({ currencyNote: null, creditHold: true, termsChange: null, linkedQuotation: "Q-1", pendingApprovals: 2, sentToInvoicing: false, aliasText: "TM Borrowdale", linesWithoutNewPrice: 1, targetHasLocations: false });
    expect(w).toContain("The new customer is on credit hold.");
    expect(w.some((x) => x.includes("quotation Q-1"))).toBe(true);
    expect(w.some((x) => x.includes("2 approval requests are"))).toBe(true);
    expect(w.some((x) => x.includes('"TM Borrowdale"'))).toBe(true);
    expect(w.at(-1)).toBe("Re-print the warehouse assembly form after saving.");
  });
});
