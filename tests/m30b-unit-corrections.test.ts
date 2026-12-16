import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseUnitCorrections, planUnitCorrections, type ProductUnitState } from "@/lib/products/unit-corrections-core";

const csv = "CODE,ITEM DESCRIPTION,OLD UNIT,NEW UNIT,REASON\n0601,Apples C/Pink 500G,KG,EA,pack\n0077,Baby Potatoes M/Dwn Kg,EA,KG,kg\n";
const p = (code: string, unit: string | null, costUnits: string[] = []): [string, ProductUnitState] => [code, { id: `id-${code}`, code, unit, costUnits }];

describe("unit corrections file", () => {
  it("reads codes and units, upper-cased", () => {
    expect(parseUnitCorrections(csv).rows).toEqual([{ code: "0601", from: "KG", to: "EA" }, { code: "0077", from: "EA", to: "KG" }]);
  });
  it("rejects duplicates, same units and missing columns", () => {
    expect(parseUnitCorrections("CODE,OLD UNIT,NEW UNIT\n1,KG,KG\n2,KG,EA\n2,KG,EA\n").errors).toHaveLength(2);
    expect(parseUnitCorrections("CODE,UNIT\n1,KG\n").errors[0]).toMatch(/required/);
  });
  it("the shipped corrections file parses clean", () => {
    const r = parseUnitCorrections(readFileSync("scripts/data/product-unit-corrections.csv", "utf8"));
    expect(r.errors).toEqual([]);
    expect(r.rows.length).toBeGreaterThan(150);
  });
});

describe("planning", () => {
  const rows = parseUnitCorrections(csv).rows;
  it("changes only a product still on the old unit and flags costs left in another unit", () => {
    const plan = planUnitCorrections(rows, new Map([p("0601", "KG", ["KG"]), p("0077", "EA")]));
    expect(plan.apply.map((a) => [a.code, a.to, a.costsLeftInOtherUnit])).toEqual([["0601", "EA", true], ["0077", "KG", false]]);
  });
  it("leaves alone a unit someone already changed, and reports done and missing ones", () => {
    const plan = planUnitCorrections(rows, new Map([p("0601", "EA")]));
    expect(plan.alreadyCorrect).toEqual(["0601"]);
    expect(plan.notFound).toEqual(["0077"]);
    expect(planUnitCorrections(rows, new Map([p("0601", "PKT"), p("0077", null)])).differs).toHaveLength(2);
  });
});

import { unitFromTrailingWord } from "@/lib/products/unit-corrections-core";

describe("unit from the trailing word", () => {
  it.each([
    ["Onion 4Kg Poc", "KG", "POC"],
    ["Oranges 3Kg Poc", "KG", "POC"],
    ["Onion 1Kg Net", "KG", "NET"],
    ["Garlic Socks 150G (Net)", "KG", "NET"],
    ["Apples Afr/Red Mk4 18Kg Box", "KG", "BOX"],
    ["Apples C/Pink E/P 1Kg  Box", "KG", "BOX"],
    ["Brinjals 400G x 16 Box", "KG", "BOX"],
    ["Fresh - Chef'S Mix 400G Satchet", "KG", "SATCHET"],
    ["Mini Salad 150G Pk", "KG", "PKT"],
    ["Beetroot 1Kg Pac", "KG", "PKT"],
    ["Mutakura 1Kg Pac", "EA", "PKT"],
    ["Cabbage Head", "KG", "HEAD"],
  ])("%s (%s) -> %s", (name, cur, unit) => expect(unitFromTrailingWord(name, cur)).toBe(unit));
  it.each([
    ["Gabriels Sardines In Tomato Sauce 118g net", "EA"],
    ["Bakers Inn Sugar Buns 4Pk", "EA"],
    ["Woolworths Freezer Bags 15 pk", "EA"],
    ["Cheese straws family pack", "EA"],
    ["Bulldak Hot Chicken 5pack", "EA"],
    ["Wine Gums Kg", "EA"],
  ])("leaves %s (%s) alone", (name, cur) => expect(unitFromTrailingWord(name, cur)).toBeNull());
});
