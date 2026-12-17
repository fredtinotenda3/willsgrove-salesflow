import { describe, expect, it } from "vitest";
import { hasPricePermission } from "@/lib/pricing/access";
import { addBuyingSchema, addSellingSchema, applyBookSchema, changeSellingSchema, deleteSellingSchema } from "@/lib/pricing/validation";
import { validateUnitPrice } from "@/lib/pricing/price-core";
import { updateUserSchema } from "@/lib/admin/validation";

describe("prices permission", () => {
  it("managers and administrators always can; a salesperson only when granted", () => {
    expect(hasPricePermission({ role: "SALES_MANAGER", canManagePrices: false })).toBe(true);
    expect(hasPricePermission({ role: "ADMINISTRATOR", canManagePrices: false })).toBe(true);
    expect(hasPricePermission({ role: "SALESPERSON", canManagePrices: false })).toBe(false);
    expect(hasPricePermission({ role: "SALESPERSON", canManagePrices: true })).toBe(true);
  });
  it("an administrator can grant it from the user dialog", () => {
    const parsed = updateUserSchema.safeParse({ canManagePrices: "true", reason: "Procurement desk needs to maintain prices" });
    expect(parsed.success && parsed.data.canManagePrices).toBe(true);
  });
});

describe("price request shapes", () => {
  it("rejects unknown fields and bad ids", () => {
    expect(addSellingSchema.safeParse({ priceListId: "a", productId: "b", unitPrice: "1.2", extra: 1 }).success).toBe(false);
    expect(addSellingSchema.safeParse({ priceListId: "a b", productId: "b", unitPrice: "1.2" }).success).toBe(false);
  });
  it("accepts a price as text or number and keeps it as text", () => {
    const a = addSellingSchema.parse({ priceListId: "l1", productId: "p1", unitPrice: 2.5, validFrom: "2026-12-14" });
    expect(a.unitPrice).toBe("2.5");
  });
  it("needs a mode for a change, a reason for a removal and real dates", () => {
    expect(changeSellingSchema.safeParse({ unitPrice: "1", mode: "other" }).success).toBe(false);
    expect(deleteSellingSchema.safeParse({ reason: "x" }).success).toBe(false);
    expect(addBuyingSchema.safeParse({ productId: "p", unitCost: "1", effectiveFrom: "14/12/2026" }).success).toBe(false);
  });
  it("a price-book save carries decisions only, never prices from the browser (M31)", () => {
    expect(applyBookSchema.safeParse({ target: { kind: "BUYING" }, decisions: [{ rowNumber: 3, productId: "p" }, { rowNumber: 4, productId: null }] }).success).toBe(true);
    expect(applyBookSchema.safeParse({ target: { kind: "BUYING" }, decisions: [] }).success).toBe(true);
    // A price smuggled into a decision is rejected outright.
    expect(applyBookSchema.safeParse({ target: { kind: "BUYING" }, decisions: [{ rowNumber: 3, productId: "p", price: "9.99" }] }).success).toBe(false);
    expect(applyBookSchema.safeParse({ target: { kind: "BUYING" }, rows: [{ name: "A", price: "1", productId: "p" }], decisions: [] }).success).toBe(false);
    expect(applyBookSchema.safeParse({ target: { kind: "SELLING" }, decisions: [] }).success).toBe(false);
    expect(applyBookSchema.safeParse({ target: { kind: "BUYING" }, sha256: "not-a-hash", decisions: [] }).success).toBe(false);
  });
  it("never accepts a zero or malformed price", () => {
    expect(validateUnitPrice("0").ok).toBe(false);
    expect(validateUnitPrice("1,5").ok).toBe(false);
    expect(validateUnitPrice("2.50").ok).toBe(true);
  });
});
