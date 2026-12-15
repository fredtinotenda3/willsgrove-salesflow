import { describe, expect, it } from "vitest";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { costLine } from "@/lib/costs/product-cost";

describe("M23 pack units count as one unit", () => {
  it("applies an EA cost to PKT / PNT lines", () => {
    for (const unit of ["PKT", "PNT", "PAC", "POC", "ea", " pkt "]) expect(costUnitMatches("EA", unit)).toBe(true);
    expect(costUnitMatches("PKT", "PNT")).toBe(true);
  });
  it("never mixes weight or box units with packs", () => {
    expect(costUnitMatches("KG", "PKT")).toBe(false);
    expect(costUnitMatches("EA", "KG")).toBe(false);
    expect(costUnitMatches("BOX", "EA")).toBe(false);
    expect(costUnitMatches("KG", "KG")).toBe(true);
    expect(costUnitMatches("EA", "")).toBe(false);
  });
  it("costLine costs a PNT line from an EA cost, and still refuses KG", () => {
    const base = { currency: "USD", unitOfMeasure: "EA", unitCost: "2.0100", effectiveFrom: new Date("2026-12-01"), enteredAt: new Date("2026-12-01") };
    expect(costLine(base, "10", "PNT")).toMatchObject({ status: "COSTED", cost: "20.10" });
    expect(costLine({ ...base, unitOfMeasure: "KG" }, "10", "PNT")).toMatchObject({ status: "UNIT_MISMATCH" });
  });
});
