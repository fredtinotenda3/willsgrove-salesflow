import { describe, expect, it } from "vitest";
import { parseMapRecords, selectResetRows, sheetNameKey, type ResetSheetRow } from "@/lib/pricing/selling-reset-core";

const row = (rowNumber: number, name: string, status: ResetSheetRow["status"], productId: string | null, price = "1.0000"): ResetSheetRow => ({ rowNumber, name, price, status, productId });

describe("sheetNameKey", () => {
  it("ignores case and repeated or edge spaces", () => {
    expect(sheetNameKey("  APPLES CRISP PINK  1.5KG ")).toBe(sheetNameKey("Apples Crisp Pink 1.5kg"));
  });
});

describe("parseMapRecords", () => {
  it("skips the header and blank rows; later entries win", () => {
    const map = parseMapRecords([["SHEET_NAME", "PRODUCT_CODE"], ["Kiwi-PNT 500G", "0734"], ["", "0001"], ["NO CODE", ""], ["kiwi-pnt  500g", "0735"]]);
    expect([...map]).toEqual([["KIWI-PNT 500G", "0735"]]);
  });
});

describe("selectResetRows", () => {
  it("loads certain matches and mapped rows, never suggestions without a map entry", () => {
    const rows = [row(3, "TOMATOES 2KG", "MATCHED", "p-tom"), row(4, "KIWI-PNT 500G", "CHOOSE", null), row(5, "ORANGE 4KG", "SUGGESTED", "p-guess")];
    const s = selectResetRows(rows, new Map([[sheetNameKey("kiwi-pnt 500g"), "p-kiwi"]]));
    expect(s.load.map((r) => [r.name, r.productId, r.via])).toEqual([["TOMATOES 2KG", "p-tom", "MATCHED"], ["KIWI-PNT 500G", "p-kiwi", "MAP"]]);
    expect(s.unmatched.map((r) => r.name)).toEqual(["ORANGE 4KG"]);
  });

  it("a certain match is not overridden by a map entry", () => {
    const s = selectResetRows([row(3, "TOMATOES 2KG", "MATCHED", "p-tom")], new Map([["TOMATOES 2KG", "p-other"]]));
    expect(s.load[0].productId).toBe("p-tom");
  });

  it("keeps the first row in sheet order when two rows point to one product, and lists the other", () => {
    const rows = [row(9, "LETTUCE PNT", "MATCHED", "p-let", "0.9000"), row(7, "LETTUCE", "MATCHED", "p-let", "0.8000")];
    const s = selectResetRows(rows, new Map());
    expect(s.load).toHaveLength(1);
    expect(s.load[0]).toMatchObject({ name: "LETTUCE", price: "0.8000" });
    expect(s.duplicates).toEqual([{ rowNumber: 9, name: "LETTUCE PNT", price: "0.9000", keptName: "LETTUCE" }]);
  });

  it("a mapped row that lands on an already-loaded product is a duplicate, not a second price", () => {
    const rows = [row(3, "ORANGES 4KG POC", "MATCHED", "p-or"), row(4, "ORANGE 4KG", "CHOOSE", null)];
    const s = selectResetRows(rows, new Map([["ORANGE 4KG", "p-or"]]));
    expect(s.load).toHaveLength(1);
    expect(s.duplicates.map((d) => d.name)).toEqual(["ORANGE 4KG"]);
  });
});
