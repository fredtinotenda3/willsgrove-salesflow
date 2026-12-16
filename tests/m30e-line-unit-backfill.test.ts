import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decideLineUnit } from "@/lib/orders/line-unit-backfill-core";

describe("order line unit backfill", () => {
  it("fills only a blank unit from the product", () => {
    expect(decideLineUnit({ lineUnit: "", productUnit: "KG" })).toBe("FILL");
    expect(decideLineUnit({ lineUnit: "  ", productUnit: "kg" })).toBe("FILL");
  });
  it("never changes a unit someone typed", () => {
    expect(decideLineUnit({ lineUnit: "EA", productUnit: "KG" })).toBe("MISMATCH");
    expect(decideLineUnit({ lineUnit: "kg", productUnit: "KG" })).toBe("OK");
  });
  it("does nothing when the product has no unit", () => {
    expect(decideLineUnit({ lineUnit: "", productUnit: null })).toBe("PRODUCT_HAS_NO_UNIT");
  });
  it("the script is guarded and audited", () => {
    const s = readFileSync("scripts/backfill-line-units.ts", "utf8");
    expect(s).toMatch(/requestedUnitCode: b\.was/);
    expect(s).toMatch(/ORDER_LINE_UNIT_FILLED/);
    expect(s).toMatch(/isDemo: false/);
  });
});
