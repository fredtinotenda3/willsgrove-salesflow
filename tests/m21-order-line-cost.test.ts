import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { costUnitMatches, formatScaled, parseScaled, totalCost, unitCostFromTotal } from "@/lib/costs/line-cost-math";
import { costForLine, type ResolvedLineCost } from "@/lib/order-cost-resolution";
import { createOrderSchema } from "@/lib/order-validation";

describe("line cost arithmetic", () => {
  it("multiplies quantity by unit cost without float error", () => {
    expect(totalCost("10", "1.25")).toBe("12.50");
    expect(totalCost("0.1", "0.2")).toBe("0.02");
    expect(totalCost("3", "0.3333")).toBe("1.00");
    expect(totalCost("12.5", "2.7")).toBe("33.75");
  });
  it("returns null for anything that is not a number", () => {
    expect(totalCost("", "1")).toBeNull();
    expect(totalCost("2", "abc")).toBeNull();
    expect(totalCost("2", "-1")).toBeNull();
  });
  it("works out the unit cost from a typed total", () => {
    expect(unitCostFromTotal("10", "12.5")).toBe("1.25");
    expect(unitCostFromTotal("3", "1")).toBe("0.3333");
    expect(unitCostFromTotal("3", "2")).toBe("0.6667");
  });
  it("refuses to divide by zero or by nothing", () => {
    expect(unitCostFromTotal("0", "5")).toBeNull();
    expect(unitCostFromTotal("", "5")).toBeNull();
    expect(unitCostFromTotal("4", "")).toBeNull();
  });
  it("round-trips a total through its unit cost", () => {
    const unit = unitCostFromTotal("8", "20")!;
    expect(totalCost("8", unit)).toBe("20.00");
  });
  it("parse/format are inverse for 4dp values", () => {
    expect(formatScaled(parseScaled("12.3400")!)).toBe("12.34");
    expect(formatScaled(parseScaled("5")!, 2)).toBe("5.00");
  });
});

describe("which cost applies to a line", () => {
  const costs = new Map<string, ResolvedLineCost>([["p1", { unitCost: "2.5000", unitOfMeasure: "KG" }]]);
  it("applies the cost only in the same unit", () => {
    expect(costUnitMatches("KG", "kg")).toBe(true);
    expect(costForLine(costs, "p1", "KG")).toBe("2.5000");
    expect(costForLine(costs, "p1", "EA")).toBeNull();
  });
  it("never invents a cost", () => {
    expect(costForLine(costs, "p2", "KG")).toBeNull();
    expect(costForLine(costs, null, "KG")).toBeNull();
    expect(costForLine(costs, "p1", "")).toBeNull();
  });
});

describe("order line input", () => {
  const base = { customerId: "c1", customerPoReference: "PO-1", salespersonId: "u1", orderDate: "2026-12-18", requestedDeliveryDate: "2026-12-19", deliveryAddress: "12 Main St", source: "MANUAL", lines: [{ originalProductDescription: "X", requestedQuantity: "1", requestedUnitCode: "KG", customerUnitPrice: "3" }] };
  it("accepts a unit cost and rejects a negative or non-numeric one", () => {
    expect(createOrderSchema.safeParse({ ...base, lines: [{ ...base.lines[0], unitCost: "1.5" }] }).success).toBe(true);
    expect(createOrderSchema.safeParse({ ...base, lines: [{ ...base.lines[0], unitCost: "-1" }] }).success).toBe(false);
    expect(createOrderSchema.safeParse({ ...base, lines: [{ ...base.lines[0], unitCost: "abc" }] }).success).toBe(false);
  });
  it("still accepts a line with no cost and no notes", () => {
    expect(createOrderSchema.safeParse(base).success).toBe(true);
  });
});

describe("costs stay private", () => {
  it("the orders route drops a typed cost unless the user has the prices permission", () => {
    const src = readFileSync("app/api/orders/route.ts", "utf8");
    expect(src).toMatch(/hasPricePermission\(actor\)/);
    expect(src).toMatch(/delete line\.unitCost/);
  });
  it("the cost lookup route is guarded and returns no cost to other users", () => {
    const src = readFileSync("app/api/orders/line-cost/route.ts", "utf8");
    expect(src).toMatch(/guardPrices\(null, "read"\)/);
    expect(src).toMatch(/if \(!guard\.canEdit\) return NextResponse\.json\(\{ success: true, canSeeCosts: false \}/);
  });
  it("the form no longer has a Notes column", () => {
    const src = readFileSync("app/orders/new/page.tsx", "utf8");
    expect(src).not.toMatch(/>Notes<\/TableHead>/);
    expect(src).toMatch(/Unit Cost/);
    expect(src).toMatch(/Total Cost/);
  });
});

describe("reports and edits use the frozen cost safely", () => {
  it("profitability and contribution fall back to the order-line cost when no Buying cost applies to the line (missing or another unit), in USD", () => {
    const prof = readFileSync("lib/profitability/queries.ts", "utf8");
    expect(prof).toMatch(/row && costUnitMatches\(row\.unitOfMeasure, l\.orderLine\.requestedUnitCode\)/);
    expect(prof).toMatch(/l\.orderLine\.unitCost && d\.order\.currency === PRICING_CURRENCY/);
    const contrib = readFileSync("lib/contribution/queries.ts", "utf8");
    // The contribution path uses the shared rule (lib/contribution/line-unit-cost.ts): product cost in the line's unit, else the order line's own cost.
    expect(contrib).toMatch(/pickUnitCost\(\{ row, lineUnit: l\.orderLine\.requestedUnitCode, frozen \}\)/);
    expect(contrib).toMatch(/l\.orderLine\.unitCost && d\.order\.currency === CONTRIBUTION_CURRENCY/);
  });
  it("changing a line's product or unit looks the cost up again instead of keeping the old one", () => {
    const src = readFileSync("lib/order-editing.ts", "utf8");
    expect(src).toMatch(/newProductId !== line\.productId \|\| newUnit !== line\.requestedUnitCode/);
    expect(src).toMatch(/data\.unitCostSource = found !== null \? "BUYING_COST" : null/);
  });
  it("lines added after the order was received get the cost too", () => {
    expect(readFileSync("lib/order-amendments.ts", "utf8")).toMatch(/costForLine\(costs, line\.productId, line\.requestedUnitCode\)/);
  });
  it("the order page loads costs only for users with the prices permission", () => {
    const src = readFileSync("app/orders/[id]/page.tsx", "utf8");
    expect(src).toMatch(/canSeeCosts = priceActor !== null && hasPricePermission\(priceActor\)/);
    expect(src).toMatch(/canSeeCosts \? await getOrderLineCosts/);
  });
});

describe("backfill script", () => {
  const src = readFileSync("scripts/backfill-order-line-costs.ts", "utf8");
  it("is a dry run unless --confirm is given", () => {
    expect(src).toMatch(/process\.argv\.includes\("--confirm"\)/);
    expect(src).toMatch(/if \(!confirm \|\| updates\.length === 0\) continue;/);
  });
  it("never overwrites a cost already on a line and only uses same-unit costs", () => {
    expect(src).toMatch(/unitCost: null, productId/);
    expect(src).toMatch(/where: \{ id: u\.id, unitCost: null \}/);
    expect(src).toMatch(/costForLine\(costs, line\.productId, line\.requestedUnitCode\)/);
  });
});

describe("editing a line's cost on the order page", () => {
  const route = readFileSync("app/api/orders/[id]/lines/[lineId]/cost/route.ts", "utf8");
  const lib = readFileSync("lib/order-line-cost-edit.ts", "utf8");
  it("needs the prices permission and a same-site request", () => {
    expect(route).toMatch(/guardPrices\(request, "edit"\)/);
  });
  it("accepts only a non-negative decimal or null", () => {
    expect(route).toMatch(/z\.object\(\{ unitCost: optionalDecimalString \}\)\.strict\(\)/);
  });
  it("is audited with the old and new value, marks the cost as typed, and refuses a cancelled order", () => {
    expect(lib).toMatch(/ORDER_LINE_COST_UPDATED/);
    expect(lib).toMatch(/beforeData: \{ unitCost: before/);
    expect(lib).toMatch(/unitCostSource: next === null \? null : "ENTERED"/);
    expect(lib).toMatch(/status === "CANCELLED"/);
  });
  it("only looks at lines that belong to the order in the URL", () => {
    expect(lib).toMatch(/where: \{ id: lineId, orderId \}/);
  });
  it("the order page shows the editable cells only to users with the prices permission", () => {
    // M58: the lines table is its own component; the page passes it the server-side permission.
    const sheet = readFileSync("app/orders/[id]/order-lines-sheet.tsx", "utf8");
    expect(sheet).toMatch(/\{canSeeCosts && \(\s*<LineCostCells/);
    expect(readFileSync("app/orders/[id]/page.tsx", "utf8")).toMatch(/<OrderLinesSheet [^>]*canSeeCosts=\{canSeeCosts\}/);
  });
});

describe("unit cost is required on order creation (for users who see costs)", () => {
  it("the form blocks a line with no cost, typed or on file", () => {
    const src = readFileSync("app/orders/new/page.tsx", "utf8");
    expect(src).toMatch(/canSeeCosts && effectiveUnitCost\(line\)\.value\.trim\(\) === ""/);
    expect(src).toMatch(/Unit Cost \*/);
  });
  it("the server refuses a line with no typed cost and none on file in its unit", () => {
    const src = readFileSync("app/api/orders/route.ts", "utf8");
    expect(src).toMatch(/lines\.\$\{index\}\.unitCost/);
    expect(src).toMatch(/costForLine\(costs, line\.productId, line\.requestedUnitCode\) === null/);
  });
  it("users without the prices permission are not asked for a cost", () => {
    const src = readFileSync("app/api/orders/route.ts", "utf8");
    expect(src.indexOf("delete line.unitCost")).toBeLessThan(src.indexOf("Unit cost is required"));
    expect(src).toMatch(/\} else \{\s*\/\/ For people who can see costs/);
  });
});
