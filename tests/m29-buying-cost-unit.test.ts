import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { addBuyingSchema, setProductUnitSchema } from "@/lib/pricing/validation";

const base = { productId: "ckabc123456789012345678", unitCost: "1.80" };

describe("add a buying cost with a unit", () => {
  it("accepts a unit and keeps it optional", () => {
    expect(addBuyingSchema.safeParse(base).success).toBe(true);
    const r = addBuyingSchema.safeParse({ ...base, unit: " kg " });
    expect(r.success).toBe(true);
  });
  it("refuses an empty, over-long or odd unit", () => {
    expect(addBuyingSchema.safeParse({ ...base, unit: "" }).success).toBe(false);
    expect(addBuyingSchema.safeParse({ ...base, unit: "A".repeat(13) }).success).toBe(false);
    expect(addBuyingSchema.safeParse({ ...base, unit: "K G;" }).success).toBe(false);
  });
  it("still refuses unknown fields", () => {
    expect(addBuyingSchema.safeParse({ ...base, setProductUnit: true }).success).toBe(false);
  });
});

describe("where the unit is saved", () => {
  const svc = readFileSync("lib/pricing/price-admin.ts", "utf8");
  it("the screen's request sets the product's unit; imports do not", () => {
    expect(readFileSync("app/api/prices/buying/route.ts", "utf8")).toMatch(/setProductUnit: true/);
    // M31: a price-book cost is stored in the product's own unit; a product with no unit is refused, never given one.
    const bookWrite = svc.slice(svc.indexOf("async function putBuyingCosts"), svc.indexOf("async function linkedFollowers"));
    expect(bookWrite).toMatch(/unitOfMeasure: unit/);
    expect(bookWrite).not.toMatch(/product\.update/);
    expect(svc).toMatch(/has no unit of measure; set it before loading its cost/);
  });
  it("only fills a product that has no unit, inside the transaction, and audits it", () => {
    expect(svc).toMatch(/OR: \[\{ unitOfMeasure: null \}, \{ unitOfMeasure: "" \}\]/);
    expect(svc).toMatch(/PRODUCT_UNIT_SET/);
    expect(svc).toMatch(/input\.setProductUnit === true && !productUnit && stated !== null/);
  });
  it("the dialog makes the unit required for a product without one", () => {
    const ui = readFileSync("app/prices/prices-client.tsx", "utf8");
    expect(ui).toMatch(/Unit \(required\)/);
    expect(ui).toMatch(/\(needsUnit && !unit\)/);
  });
});

describe("set a product's unit from either Prices tab", () => {
  it("validates the request", () => {
    expect(setProductUnitSchema.safeParse({ productId: "ckabc123456789012345678", unit: "kg" }).success).toBe(true);
    expect(setProductUnitSchema.safeParse({ productId: "ckabc123456789012345678" }).success).toBe(false);
    expect(setProductUnitSchema.safeParse({ productId: "ckabc123456789012345678", unit: "" }).success).toBe(false);
  });
  const svc = readFileSync("lib/pricing/price-admin.ts", "utf8");
  it("never changes an existing unit and audits the change", () => {
    expect(svc).toMatch(/already has the unit/);
    expect(svc).toMatch(/set\.count !== 1/);
    expect(svc).toMatch(/via: "prices screen"/);
  });
  it("both tabs read the same unit (the product's own) and offer Set unit when it is missing", () => {
    const ui = readFileSync("app/prices/prices-client.tsx", "utf8");
    expect((ui.match(/<UnitCell /g) ?? []).length).toBe(2);
    expect(ui).toMatch(/Set unit/);
    expect(ui).not.toMatch(/r\.unit \?\? r\.costUnit/);
    expect(readFileSync("app/api/prices/product-unit/route.ts", "utf8")).toMatch(/priceMutation/);
  });
});
