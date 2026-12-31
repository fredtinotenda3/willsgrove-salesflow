import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { misfits, openByItem, routeFileSchema, takeOff } from "@/lib/invoice-first/route-batch-core";
import { decideRows, sheetFileSchema } from "@/lib/trips/backfill-core";

const open = openByItem([{ itemCode: "0558", open: "100" }, { itemCode: "0546", open: "30" }, { itemCode: "0546", open: "10" }, { itemCode: null, open: "5" }]);
const line = (itemCode: string | null, quantity: string) => ({ itemCode, description: itemCode, quantity });

describe("M75 an invoice without its PO", () => {
  it("fits only when everything on it was ordered and is still open", () => {
    expect(misfits([line("0558", "100.00"), line("0546", "40.00")], open)).toEqual([]);
    expect(misfits([line("0558", "100.5")], open)).toEqual(["0558: invoiced 100.5, still open 100"]);
    expect(misfits([line("0553", "1")], open)).toEqual(["0553 was not ordered"]);
    expect(misfits([line(null, "1")], open)).toHaveLength(1);
    expect(misfits([line("0546", "25"), line("0546", "25")], open)).toEqual(["0546: invoiced 50, still open 40"]);
  });
  it("uses up what an earlier invoice of the run took", () => {
    const rest = takeOff(open, [line("0558", "60"), line("0546", "50")]);
    expect([rest.get("0558"), rest.get("0546")]).toEqual(["40", "0"]);
    expect(misfits([line("0558", "41")], rest)).toHaveLength(1);
  });
});

describe("M75 the typed files of 28 and 29 December", () => {
  const read = (f: string) => JSON.parse(readFileSync(`data/despatch/${f}`, "utf8"));
  it("are valid, and every sheet but the ticked one (Spencer, M87) is on the road, with no invoice on two sheets", () => {
    routeFileSchema.parse(read("2026-12-28-invoices.json"));
    const { sheets } = sheetFileSchema.parse(read("2026-12-28-to-29.json"));
    expect(sheets.filter((s) => !s.onTheRoad).map((s) => s.id)).toEqual(["2026-12-28-SPENCER"]);
    const skipped = [...decideRows(sheets).values()].flat().filter((d) => d.skip).map((d) => d.skip);
    expect(new Set(skipped)).toEqual(new Set(["no invoice number on the sheet"]));
  });
});
