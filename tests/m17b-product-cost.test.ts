import { describe, expect, it } from "vitest";
import { checkMapping, costLine, resolveEffectiveCost, suggestCostColumnMapping, validateCostImportRows } from "@/lib/costs/product-cost";
import { productCostSchema, vehicleCostRateSchema, pinSchema, costImportConfirmSchema } from "@/lib/costs/validation";

const row = (currency: string, unitCost: string, effectiveFrom: string, enteredAt: string, unitOfMeasure = "KG") => ({ currency, unitCost, unitOfMeasure, effectiveFrom, enteredAt });

describe("effective product cost", () => {
  const rows = [row("USD", "1.00", "2026-01-01", "2026-01-01T08:00:00Z"), row("USD", "1.20", "2026-06-01", "2026-05-20T08:00:00Z"), row("USD", "1.25", "2026-06-01", "2026-05-21T08:00:00Z"), row("USD", "2.00", "2027-01-01", "2026-11-01T08:00:00Z"), row("ZWG", "30", "2026-01-01", "2026-01-01T08:00:00Z")];
  it("uses the latest effective row on or before the sale date", () => {
    expect(resolveEffectiveCost(rows, "USD", "2026-03-15")?.unitCost).toBe("1.00");
    expect(resolveEffectiveCost(rows, "USD", "2026-12-31")?.unitCost).toBe("1.25");
  });
  it("same effective date: the most recently entered row wins (a correction)", () => {
    expect(resolveEffectiveCost(rows, "USD", "2026-06-01")?.unitCost).toBe("1.25");
  });
  it("cost not loaded (null, never zero) before the first row or in another currency", () => {
    expect(resolveEffectiveCost(rows, "USD", "2025-12-31")).toBeNull();
    expect(resolveEffectiveCost(rows, "EUR", "2026-12-31")).toBeNull();
  });
  it("computes line cost only in the same unit", () => {
    expect(costLine(rows[0], "10", "kg")).toEqual({ status: "COSTED", unitCost: "1.0000", cost: "10.00" });
    expect(costLine(rows[0], "10", "PNT")).toEqual({ status: "UNIT_MISMATCH", costUnit: "KG", lineUnit: "PNT" });
    expect(costLine(null, "10", "KG")).toEqual({ status: "COST_NOT_LOADED" });
  });
});

describe("cost import mapping and validation", () => {
  const products = new Map([["0012", { id: "p12", unitOfMeasure: "KG" }], ["ABC", { id: "pabc", unitOfMeasure: "PNT" }], ["NOUNIT", { id: "pnu", unitOfMeasure: null }]]);
  const defaults = { currency: "USD", effectiveFrom: "2026-12-01" };
  it("suggests a mapping from header names, without reusing a column", () => {
    expect(suggestCostColumnMapping(["Item No.", "Description", "Unit Cost", "Currency", "UoM", "Valid From"])).toEqual({ itemCode: 0, unitCost: 2, currency: 3, unitOfMeasure: 4, effectiveFrom: 5 });
    expect(suggestCostColumnMapping(["Item Code", "Cost"])).toEqual({ itemCode: 0, unitCost: 1 });
  });
  it("requires item code and cost columns, in range and not shared", () => {
    expect(checkMapping({ unitCost: 1 }, 2)).toMatch(/item code/);
    expect(checkMapping({ itemCode: 0 }, 2)).toMatch(/unit cost/);
    expect(checkMapping({ itemCode: 0, unitCost: 5 }, 2)).toMatch(/does not exist/);
    expect(checkMapping({ itemCode: 0, unitCost: 0 }, 2)).toMatch(/same column/);
    expect(checkMapping({ itemCode: 0, unitCost: 1 }, 2)).toBeNull();
  });
  it("imports valid rows and reports every rejected row with a reason", () => {
    const rows = [
      ["12", "1.50", "", "", "01/06/2026"], // padded code, dd/mm/yyyy
      ["ABC", "0.80", "usd", "PNT", ""],
      ["ZZZ", "1", "", "", ""], // unknown code
      ["ABC", "0", "", "", ""], // zero cost
      ["ABC", "abc", "", "", ""], // not a number
      ["0012", "1", "", "PNT", ""], // unit mismatch
      ["NOUNIT", "1", "", "", ""], // no unit anywhere
      ["ABC", "1", "", "", "31/02/2026"], // impossible date
      ["", "", "", "", ""], // blank: ignored
    ];
    const { valid, errors } = validateCostImportRows(rows, { itemCode: 0, unitCost: 1, currency: 2, unitOfMeasure: 3, effectiveFrom: 4 }, products, defaults);
    expect(valid.map((v) => [v.productId, v.unitCost, v.currency, v.unitOfMeasure, v.effectiveFrom])).toEqual([
      ["p12", "1.5000", "USD", "KG", "2026-06-01"],
      ["pabc", "0.8000", "USD", "PNT", "2026-12-01"],
    ]);
    expect(errors.map((e) => e.rowNumber)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(errors.find((e) => e.rowNumber === 4)?.message).toMatch(/greater than zero/);
  });
  it("rejects both rows of a duplicate (item, currency, date) instead of picking one", () => {
    const { valid, errors } = validateCostImportRows([["ABC", "1"], ["ABC", "2"]], { itemCode: 0, unitCost: 1 }, products, defaults);
    expect(valid).toEqual([]);
    expect(errors.map((e) => e.rowNumber)).toEqual([1, 2]);
  });
});

describe("cost request schemas", () => {
  it("product cost: positive, up to 4 decimals, real date, USD default", () => {
    expect(productCostSchema.safeParse({ productId: "p", unitCost: "1.2345", effectiveFrom: "2026-12-01" }).success).toBe(true);
    expect(productCostSchema.parse({ productId: "p", unitCost: "1", effectiveFrom: "2026-12-01" }).currency).toBe("USD");
    expect(productCostSchema.safeParse({ productId: "p", unitCost: "0", effectiveFrom: "2026-12-01" }).success).toBe(false);
    expect(productCostSchema.safeParse({ productId: "p", unitCost: "1.23456", effectiveFrom: "2026-12-01" }).success).toBe(false);
    expect(productCostSchema.safeParse({ productId: "p", unitCost: "1", effectiveFrom: "2026-02-30" }).success).toBe(false);
  });
  it("vehicle rate needs at least one figure", () => {
    expect(vehicleCostRateSchema.safeParse({ vehicleId: "v", effectiveFrom: "2026-12-01" }).success).toBe(false);
    expect(vehicleCostRateSchema.safeParse({ vehicleId: "v", effectiveFrom: "2026-12-01", runningCostPerKm: "0.35" }).success).toBe(true);
  });
  it("pin: coordinates in range, clearing needs a reason", () => {
    expect(pinSchema.safeParse({ action: "pin", latitude: -17.8, longitude: 31, basis: "ACTUAL_PIN" }).success).toBe(true);
    expect(pinSchema.safeParse({ action: "pin", latitude: -97, longitude: 31, basis: "ACTUAL_PIN" }).success).toBe(false);
    expect(pinSchema.safeParse({ action: "clear", reason: "" }).success).toBe(false);
  });
  it("import options carry a mapping and a default date", () => {
    expect(costImportConfirmSchema.safeParse({ mapping: { itemCode: 0, unitCost: 1 }, defaultEffectiveFrom: "2026-12-01" }).success).toBe(true);
    expect(costImportConfirmSchema.safeParse({ mapping: { itemCode: -1 }, defaultEffectiveFrom: "2026-12-01" }).success).toBe(false);
  });
});

import { checkProductDeletable } from "@/lib/admin/deletion-policy";

describe("product deletion with cost history", () => {
  it("a product with cost history is archived, not deleted", () => {
    const v = checkProductDeletable({ orderLines: 0, costs: 2 });
    expect(v.deletable).toBe(false);
    expect(JSON.stringify(v)).toContain("cost history");
  });
});
