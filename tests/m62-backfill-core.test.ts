import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { customerMatches, decideRows, departureInstant, invoiceDigits, plate, rowDates, sheetFileSchema } from "@/lib/trips/backfill-core";

const file = sheetFileSchema.parse(JSON.parse(readFileSync("data/despatch/2026-12-22-to-25.json", "utf8")));
const decisions = decideRows(file.sheets);
const skipped = (sheet: string, invoice: string) => decisions.get(sheet)!.filter((d) => d.row.invoice === invoice).map((d) => d.skip);

describe("M62 despatch sheet rules", () => {
  it("accepts the typed sheets and lists the hired trucks", () => {
    expect(file.sheets).toHaveLength(7);
    expect(file.sheets.every((s) => s.assistant)).toBe(true);
    expect(file.hiredTrucks).toEqual(["AGT9080", "AFT7496", "AFG6749"]);
  });
  it("uses an invoice written on two sheets on neither", () => {
    const sheet = (id: string) => ({ ...file.sheets[0]!, id, rows: [{ invoice: "111", customer: "TM Gweru" }] });
    const two = decideRows([sheet("one"), sheet("two")]);
    expect(two.get("one")![0]!.skip).toContain("also on sheet two");
    expect(two.get("two")![0]!.skip).toContain("also on sheet one");
  });
  it("leaves no invoice on two of the typed sheets", () => {
    expect([...decisions.values()].flat().filter((d) => d.skip?.startsWith("also on sheet"))).toEqual([]);
  });
  it("takes the dates written beside a row, never delivering before leaving", () => {
    const sheet = { date: "2026-12-24" };
    expect(rowDates(sheet, [{}])).toEqual({ left: "2026-12-24", delivered: "2026-12-24" });
    expect(rowDates(sheet, [{ date: "2026-12-22", delivered: "2026-12-25" }])).toEqual({ left: "2026-12-22", delivered: "2026-12-25" });
  });
  it("leaves out reversed, blank and held rows and counts a repeat once", () => {
    expect(skipped("2026-12-24-AFK5777", "670650")).toEqual(["marked reversed on the sheet"]);
    expect(skipped("2026-12-25-AGT9080", "")).toEqual(["no invoice number on the sheet"]);
    expect(skipped("2026-12-22-AFK5777", "666656")[0]).toContain("held:");
    expect(skipped("2026-12-22-AFK5777", "666923")).toEqual([null, "written twice on this sheet (counted once)"]);
  });
  it("checks the written customer against the order", () => {
    expect(customerMatches("TM Gweru", "TM Pick n Pay Gweru Main")).toBe(true);
    expect(customerMatches("TM Kwekwe", "TM Pick n Pay Gweru")).toBe(false);
    expect(customerMatches("Carib Bay", "Caribbea Bay Resort")).toBe(true);
    expect(customerMatches("TM Chinhoyi South", "TM Chinhoyi North")).toBe(false);
    expect(customerMatches("TM Chinhoyi South", "TM Chinhoyi")).toBe(true);
    expect(customerMatches("TM", "TM Gweru")).toBe(false);
  });
  it("normalises numbers, plates and the departure time", () => {
    expect(invoiceDigits("HRE666929")).toBe("666929");
    expect(plate("aft 7496")).toBe("AFT7496");
    expect(departureInstant("2026-12-22").toISOString()).toBe("2026-12-22T04:00:00.000Z");
  });
  it("refuses an unknown key, so a mistyped edit is not ignored", () => {
    expect(sheetFileSchema.safeParse({ ...file, sheets: [{ ...file.sheets[0], assistent: "x" }] }).success).toBe(false);
  });
});
