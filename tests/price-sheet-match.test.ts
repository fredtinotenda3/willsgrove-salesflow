import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { aliasKey, buildProductIndex, detectSheetColumns, matchSheetName, nameTokens, readSheetRows } from "@/lib/pricing/sheet-match-core";
import { readPriceSheet } from "@/lib/pricing/sheet-file";

const products = [
  { id: "p1", code: "1001", name: "Apples Fuji 1.5Kg", unit: "PACK" },
  { id: "p2", code: "1002", name: "Banana per Kg", unit: "KG" },
  { id: "p3", code: "1003", name: "Plums Kg", unit: "KG" },
  { id: "p4", code: "1004", name: "Plums Per Kg", unit: "KG" },
  { id: "p5", code: "1005", name: "Baby Marrow 250G Punnet", unit: "PNT" },
  { id: "p6", code: "1006", name: "Cabbage", unit: "EACH" },
  { id: "p7", code: "1007", name: "Cabbage", unit: "EACH" },
];
const index = buildProductIndex(products);

describe("alias key", () => {
  it("ignores case, punctuation and spacing but keeps meaning", () => {
    expect(aliasKey("APPLES  G/DEL  P/KG")).toBe(aliasKey("apples g/del p/kg"));
    expect(aliasKey("Banana per Kg")).not.toBe(aliasKey("Banana per 2Kg"));
  });
  it("folds plurals and unit words into the same tokens", () => {
    expect(nameTokens("Apple Fuji Per Kg")).toEqual(expect.arrayContaining(nameTokens("Apples Fuji Kg")));
  });
});

describe("matching a sheet name to a product", () => {
  it("treats 'PLUMS /KG' and 'Plums Kg' as the same name", () => {
    expect(matchSheetName(index, new Map(), "PLUMS /KG")).toMatchObject({ status: "MATCHED", productId: "p3" });
  });
  it("matches an identical, unique name for certain", () => {
    const m = matchSheetName(index, new Map(), "BANANA PER KG");
    expect(m).toMatchObject({ status: "MATCHED", productId: "p2", source: "EXACT_NAME" });
  });
  it("uses a confirmed alias before anything else", () => {
    const m = matchSheetName(index, new Map([[aliasKey("BANANA P/KG"), "p2"]]), "BANANA P/KG");
    expect(m).toMatchObject({ status: "MATCHED", productId: "p2", source: "ALIAS" });
  });
  it("never auto-matches when two products have the same name", () => {
    const m = matchSheetName(index, new Map(), "Cabbage");
    expect(m.status).toBe("CHOOSE");
    expect(m.productId).toBeNull();
  });
  it("only suggests, never matches, a similar name", () => {
    const m = matchSheetName(index, new Map(), "APPLE FUJI 1.5KG");
    expect(m.status).toBe("SUGGESTED");
    expect(m.productId).toBe("p1");
  });
  it("does not suggest when two products fit equally well", () => {
    expect(matchSheetName(index, new Map(), "PLUMS").status).toBe("CHOOSE");
  });
  it("a different pack size is not the same product", () => {
    const m = matchSheetName(index, new Map(), "BABY MARROW 500G PNT");
    expect(m.status).not.toBe("MATCHED");
    expect(m.status === "SUGGESTED" && m.productId === "p5").toBe(false);
  });
  it("a product whose name states no size is still offered (with a Use button) for a sheet name that does", () => {
    const idx = buildProductIndex([{ id: "r1", code: "90383", name: "BABY RADISH RED PNT", unit: "PNT" }]);
    const m = matchSheetName(idx, new Map(), "BABY RADISH RED PNT 250G");
    expect(m.candidates.map((c) => c.productId)).toContain("r1");
    // Offered, never pre-selected: a person confirms it.
    expect(m.status).toBe("CHOOSE");
    expect(m.productId).toBeNull();
  });
  it("two stated sizes that differ are still kept apart", () => {
    const idx = buildProductIndex([{ id: "r2", code: "1", name: "Baby Radish Red 500G Pnt", unit: "PNT" }]);
    expect(matchSheetName(idx, new Map(), "BABY RADISH RED PNT 250G").candidates).toHaveLength(0);
  });
  it("an unknown name needs a choice and offers no guess", () => {
    const m = matchSheetName(index, new Map(), "DRAGON FRUIT /KG");
    expect(m.status).toBe("CHOOSE");
    expect(m.productId).toBeNull();
  });
});

describe("reading sheet rows", () => {
  const cols = { name: 0, price: 1, code: null };
  it("skips placeholder, missing and non-numeric prices and says why", () => {
    const { rows, problems } = readSheetRows([["A", "1.50"], ["B", "0"], ["C", "0.001"], ["D", ""], ["E", "abc"], ["", "3"]], cols);
    expect(rows.map((r) => r.name)).toEqual(["A"]);
    expect(problems).toHaveLength(5);
    expect(rows[0].price).toBe("1.5000");
  });
  it("never picks one of two conflicting prices for the same name: both are left out and reported", () => {
    const { rows, problems } = readSheetRows([["Apples", "1.00"], ["APPLES", "2.00"]], cols);
    expect(rows).toHaveLength(0);
    expect(problems).toHaveLength(1);
  });
  it("counts a repeated name with the same price once", () => {
    const { rows } = readSheetRows([["Apples", "1.00"], ["APPLES", "1"]], cols);
    expect(rows).toHaveLength(1);
  });
  it("finds columns by heading", () => {
    expect(detectSheetColumns(["Order Code", "Name", "Supplier", "Nett Cost"])).toEqual({ name: 1, price: 3, code: 0 });
    expect(detectSheetColumns(["Product", "Buying Cost ($)"])).toEqual({ name: 0, price: 1, code: null });
    expect(detectSheetColumns(["Foo", "Bar"])).toBeNull();
  });
});

describe("reading a file", () => {
  it("reads a CSV and reports sheet row numbers", async () => {
    const csv = "Product,Price\r\nApples,1.2\r\nPears,0\r\n";
    const r = await readPriceSheet(new TextEncoder().encode(csv), "p.csv");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.rows).toHaveLength(1);
      expect(r.problems[0].rowNumber).toBe(3);
    }
  });
  it("reads an xlsx whose headings start below a title row", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("S");
    ws.addRow(["Willsgrove"]);
    ws.addRow(["Order Code", "Name", "Supplier", "Nett Cost"]);
    ws.addRow([100001, "APPLE FUJI 1.5KG", "X", 2.5]);
    ws.addRow([100002, "BABY SPINACH", "X", 0.001]);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    const r = await readPriceSheet(buf, "t.xlsx");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.rows).toEqual([{ rowNumber: 3, name: "APPLE FUJI 1.5KG", code: "100001", price: "2.5000" }]);
      expect(r.problems[0].rowNumber).toBe(4);
    }
  });
  it("rejects an unsupported file, an empty file and a sheet without price headings", async () => {
    expect((await readPriceSheet(new Uint8Array([1]), "x.pdf")).ok).toBe(false);
    expect((await readPriceSheet(new Uint8Array(), "x.csv")).ok).toBe(false);
    expect((await readPriceSheet(new TextEncoder().encode("a,b\n1,2\n"), "x.csv")).ok).toBe(false);
  });
});

import { unitFromName } from "@/lib/pricing/sheet-match-core";
describe("unit read from a name (used only when the product has no unit)", () => {
  it.each([
    ["APPLES G/DEL P/KG", "KG"],
    ["PLUMS /KG", "KG"],
    ["APRICOT PNT 500G", "PNT"],
    ["BABY MARROW 250G Punnet", "PNT"],
    ["GREEN MEALIES each", "EA"],
    ["APPLE FUJI 1.5KG", "EA"],
    ["MIXED APPLES 6S", "EA"],
    ["CARROTS 10KG BAG", "BAG"],
    ["TOMATOES BOX", "BOX"],
    ["RHUBARB", null],
  ])("%s -> %s", (name, unit) => expect(unitFromName(name)).toBe(unit));
});

describe("pre-selecting a close product", () => {
  const idx = buildProductIndex([
    { id: "a1", code: "1", name: "Apples G/Smith Per Kg", unit: null },
    { id: "a2", code: "2", name: "Apples G/Del Lse - Kg", unit: null },
    { id: "b1", code: "3", name: "Baby Potatoes Washed 1Kg", unit: null },
    { id: "c1", code: "4", name: "English Cucumber per kg", unit: null },
    { id: "d1", code: "5", name: "Mashed Potatoes/kg", unit: null },
    { id: "e1", code: "6", name: "Garlic & Herb Crushed - AJS Country Style 150g", unit: null },
    { id: "f1", code: "7", name: "Grapes White 10 X 500G Pnts", unit: null },
    { id: "g1", code: "8", name: "Broccoli Per Kg", unit: null },
    { id: "g2", code: "9", name: "Broccoli  Per  Kg", unit: null },
    { id: "g3", code: "10", name: "Broccoli Pnt 300G", unit: null },
  ]);
  const m = (name: string) => matchSheetName(idx, new Map(), name);

  it("reads abbreviations: G/S is Granny Smith and not Golden Delicious (same meaning, so matched outright)", () => {
    expect(m("APPLES G/S P/KG")).toMatchObject({ status: "MATCHED", source: "SAME_MEANING", productId: "a1" });
  });
  it("suggests a name with one extra word", () => {
    expect(m("BABY POTATOES 1KG")).toMatchObject({ status: "SUGGESTED", productId: "b1" });
  });
  it("never pre-selects a product sold in a different unit", () => {
    expect(m("CUCUMBER ENGLISH EACH").status).toBe("CHOOSE");
  });
  it("never pre-selects a longer product for a very short sheet name", () => {
    expect(m("POTATOES KG").status).toBe("CHOOSE");
  });
  it("does not turn a plain product into a flavoured variant", () => {
    expect(m("CRUSHED GARLIC 150G").status).toBe("CHOOSE");
  });
  it("does not turn a single pack into a case", () => {
    expect(m("GRAPES WHITE 500G").status).toBe("CHOOSE");
  });
  it("duplicate products with the same description: matched to one, and the other gets the same price", () => {
    const r = m("BROCCOLI P/KG");
    expect(r).toMatchObject({ status: "MATCHED", source: "SAME_MEANING" });
    expect(["g1", "g2"]).toContain(r.productId);
    const extras = sameMeaningExtras(idx, [{ name: "BROCCOLI P/KG", productId: r.productId }])[0].map((p) => p.id);
    expect(extras).toEqual([r.productId === "g1" ? "g2" : "g1"]);
  });
  it("still breaks a tie between close (not identical) products and says so", () => {
    const r = m("BROCCOLI LOOSE P/KG");
    expect(r.status).toBe("SUGGESTED");
    expect(r.reason).toMatch(/equally well/);
  });
  it("PTN and PNP mean a punnet", () => {
    expect(unitFromName("BROCCOLI 300G PTN")).toBe("PNT");
    expect(unitFromName("BLUE BERRIES PNP 125G")).toBe("PNT");
  });
});

import { pickSoldCandidate } from "@/lib/pricing/sheet-match-core";
describe("pickSoldCandidate", () => {
  const c = (id: string, score: number) => ({ productId: id, code: id, name: id, unit: null, score });
  it("takes the single close product that has been sold", () => {
    expect(pickSoldCandidate([c("a", 0.9), c("b", 0.85)], new Set(["a"]))?.productId).toBe("a");
  });
  it("takes the clearly better of two sold products", () => {
    expect(pickSoldCandidate([c("a", 0.9), c("b", 0.85)], new Set(["a", "b"]))?.productId).toBe("a");
  });
  it("refuses when none or two sold products are close, or the sold one is not close", () => {
    expect(pickSoldCandidate([c("a", 0.9), c("b", 0.85)], new Set())).toBeNull();
    expect(pickSoldCandidate([c("a", 0.9), c("b", 0.9)], new Set(["a", "b"]))).toBeNull();
    expect(pickSoldCandidate([c("a", 0.9), c("b", 0.6)], new Set(["b"]))).toBeNull();
  });
});

describe("heading detection with underscores", () => {
  it("accepts PRODUCT_NAME / UNIT_PRICE", async () => {
    const { detectSheetColumns } = await import("@/lib/pricing/sheet-match-core");
    expect(detectSheetColumns(["PRODUCT_NAME", "UNIT_PRICE"])).toEqual({ name: 0, price: 1, code: null });
    expect(detectSheetColumns(["Product", "Buying Cost ($)"])).toEqual({ name: 0, price: 1, code: null });
  });
});

import { meaningKey, sameMeaningExtras, unitsAgree } from "@/lib/pricing/sheet-match-core";

describe("same meaning: one item written two ways", () => {
  it.each([
    ["APPLES R/G P/KG", "Apple Royal Gala Per Kg"],
    ["1/2  CABBAGE", "Cabbage - Half"],
    ["1/4 CABBAGE", "Cabbage Quarter"],
    ["APPLES G/D P/KG", "Apples Golden Delicious Per Kg"],
    ["APPLES G/S P/KG", "Apples Granny Smith Kg"],
    ["LETTUCE PNT", "Lettuce Punnet"],
    ["KIWI FRUIT P/KG", "Kiwi Fruits Kg"],
  ])("%s = %s", (a, b) => {
    expect(meaningKey(a)).toBe(meaningKey(b));
  });

  it.each([
    ["APPLES R/G P/KG", "Apples R/Gala C1 Per Kg", "a grade (C1) is a different item"],
    ["APPLES R/G P/KG", "Apples R/Gala 1Kg", "a 1Kg pack is not a per-kilo price"],
    ["ONION LOCAL P/KG", "Onion 1Kg Net", "a 1Kg net is not a per-kilo price"],
    ["ONION LOCAL P/KG", "Onions Kg", "LOCAL is kept: local and imported can differ"],
    ["APPLES G/D P/KG", "Apples G/Del Lse - Kg", "LOOSE is kept"],
    ["LETTUCE", "Lettuce Pnt", "a punnet is a pack, not the head"],
    ["1/2 CABBAGE", "1/4 Cabbage", "half is not a quarter"],
    ["APPLE R/G 1.5KG PACK", "Apples R/Gala 1.5Kg", "a PACK word is kept"],
  ])("%s is not %s (%s)", (a, b) => {
    expect(meaningKey(a)).not.toBe(meaningKey(b));
  });

  it("units must not contradict: a per-KG sheet name never prices a product sold per BOX", () => {
    expect(unitsAgree("APPLES R/G P/KG", "BOX")).toBe(false);
    expect(unitsAgree("APPLES R/G P/KG", "kg")).toBe(true);
    expect(unitsAgree("APPLES R/G P/KG", null)).toBe(true);
  });

  const idx = buildProductIndex([
    { id: "c1", code: "0654", name: "Apples R/Gala C1 Per Kg", unit: "KG" },
    { id: "rg", code: "0005", name: "Apple Royal Gala Per Kg", unit: "KG" },
    { id: "k1", code: "0651", name: "Apples R/Gala 1Kg", unit: "KG" },
    { id: "half", code: "0166", name: "Cabbage - Half", unit: "KG" },
  ]);

  it("a sheet name that means one product's description is matched to it", () => {
    const m = matchSheetName(idx, new Map(), "1/2  CABBAGE");
    expect(m).toMatchObject({ status: "MATCHED", source: "SAME_MEANING", productId: "half" });
  });

  it("a row confirmed onto one product also prices the products that mean the same as the sheet name", () => {
    // R/G P/KG was confirmed onto C1 earlier; Royal Gala Per Kg means exactly R/G P/KG, so it gets the price too. The 1Kg pack does not.
    expect(sameMeaningExtras(idx, [{ name: "APPLES R/G P/KG", productId: "c1" }]).map((l) => l.map((p) => p.code))).toEqual([["0005"]]);
  });

  it("never adds a product another row of the sheet prices, and nothing when two rows mean the same", () => {
    expect(sameMeaningExtras(idx, [{ name: "APPLES R/G P/KG", productId: "c1" }, { name: "ROYAL GALA PER KG", productId: "rg" }])).toEqual([[], []]);
    expect(sameMeaningExtras(idx, [{ name: "APPLES R/G P/KG", productId: "c1" }, { name: "APPLE ROYAL GALA KG", productId: null }])).toEqual([[], []]);
    expect(sameMeaningExtras(idx, [{ name: "APPLES R/G P/KG", productId: "c1" }, { name: "Something else", productId: "rg" }])).toEqual([[], []]);
  });
});
