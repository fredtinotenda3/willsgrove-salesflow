import { describe, expect, it } from "vitest";
import { hasPricePermission } from "@/lib/pricing/access";
import { addBuyingSchema, addSellingSchema, applySheetSchema, changeSellingSchema, deleteSellingSchema } from "@/lib/pricing/validation";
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
  it("limits a sheet apply to 2000 rows and needs a product on each", () => {
    const row = { name: "A", price: "1", productId: "p" };
    expect(applySheetSchema.safeParse({ target: { kind: "BUYING" }, rows: [row] }).success).toBe(true);
    expect(applySheetSchema.safeParse({ target: { kind: "BUYING" }, rows: [] }).success).toBe(false);
    expect(applySheetSchema.safeParse({ target: { kind: "BUYING" }, rows: Array.from({ length: 2001 }, () => row) }).success).toBe(false);
    expect(applySheetSchema.safeParse({ target: { kind: "SELLING" }, rows: [row] }).success).toBe(false);
  });
  it("never accepts a zero or malformed price", () => {
    expect(validateUnitPrice("0").ok).toBe(false);
    expect(validateUnitPrice("1,5").ok).toBe(false);
    expect(validateUnitPrice("2.50").ok).toBe(true);
  });
});
