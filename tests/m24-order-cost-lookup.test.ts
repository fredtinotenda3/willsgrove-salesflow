import { describe, expect, it } from "vitest";
import { normaliseCodeText, normaliseNameKey } from "@/lib/costs/line-cost-lookup-core";
import { readCost, readSapCosts, rowsToRecords } from "@/lib/pricing/sap-cost-core";

describe("M24 line cost lookup helpers", () => {
  it("keeps leading zeros in codes and drops spaces", () => {
    expect(normaliseCodeText(" 0003 ")).toBe("0003");
    expect(normaliseCodeText("00 03")).toBe("0003");
    expect(normaliseCodeText("")).toBeNull();
    expect(normaliseCodeText(null)).toBeNull();
  });
  it("compares descriptions ignoring case and spacing", () => {
    expect(normaliseNameKey("  Apple   Fuji PER Kg ")).toBe("apple fuji per kg");
    expect(normaliseNameKey("   ")).toBeNull();
  });
});

describe("M24 SAP average cost list", () => {
  it("reads costs and refuses zero, blank, negative and junk", () => {
    expect(readCost(1.51)).toBe("1.51");
    expect(readCost("14.8100")).toBe("14.81");
    expect(readCost(0)).toBeNull();
    expect(readCost(null)).toBeNull();
    expect(readCost(-2)).toBeNull();
    expect(readCost("abc")).toBeNull();
  });
  it("skips unusable rows and a repeated code, and says why", () => {
    const r = readSapCosts([
      { ItemCode: "0002", Description: "Apple C. Pink Per Kg", Avg_Cost: "1.5100" },
      { ItemCode: "0656", Description: "Apples R/Gala", Avg_Cost: "0.0000" },
      { ItemCode: "0002", Description: "dup", Avg_Cost: "9" },
      { ItemCode: "", Description: "x", Avg_Cost: "1" },
    ]);
    expect(r.rows).toEqual([{ code: "0002", name: "Apple C. Pink Per Kg", cost: "1.51" }]);
    expect(r.skipped.map((s) => s.line)).toEqual([3, 4, 5]);
  });
  it("reads the shipped file", async () => {
    const { readFileSync } = await import("node:fs");
    const { parseCsvRecords, stripBom } = await import("@/lib/csv-parser");
    const r = readSapCosts(rowsToRecords(parseCsvRecords(stripBom(readFileSync("business-data/prices/sap-avg-costs.csv", "utf8")))));
    expect(r.rows.length).toBe(314);
    expect(r.skipped).toEqual([]);
    expect(r.rows.find((x) => x.code === "0003")?.cost).toBe("1.4");
  });
});
