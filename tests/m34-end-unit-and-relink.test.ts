import { describe, it, expect } from "vitest";
import { endUnit, planEndUnitFixes, productUnit } from "@/lib/products/end-unit";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { auditLine, buildBookIndex, willWrite, type AuditLineInput, type AuditProduct } from "@/lib/pricing/line-audit-core";
import type { BookRow, ReconciledRow } from "@/lib/pricing/price-book-core";

/**
 * Milestone 34 -- a product's unit is the unit word at the end of its description, and its buying cost is exactly the
 * Avg_Cost on its row. Rows and lines are real: Willsgrove_Buying_costs_price_book.xlsx and the TM orders of trip
 * TRP-20261215-61DC2789 ("APPLES T/R P/KG" and "APPLES G/S P/KG" were on the 18 kg box products).
 */

describe("end unit", () => {
  it.each([
    ["Apple Top Red Per Kg", "KG"], ["Apples G/Smith Per Kg", "KG"], ["Pears Packham -Kgs", "KG"], ["Apples Fuji Kg", "KG"], ["Sugar Beans Perkg", "KG"], ["Apples C/Red Lse C1 - Kg", "KG"],
    ["Apples Fuji Mk4 18Kg Box", "BOX"], ["Apples G/Smith 8 X 1.5Kg Econo", "BOX"], ["Pineapple Box C12", "BOX"],
    ["Oranges 2Kg Net", "NET"], ["Garlic Socks 150G (Net)", "NET"], ["Oranges 4Kg Poc", "POC"], ["Cabbage Red Head", "HEAD"], ["Leeks Bunch Large", "BUNCH"], ["Parsley Bnc", "BUNCH"],
    ["Tomatoes -1Kg Pnt", "PNT"], ["Baby Marrow 250G Punnet", "PNT"], ["Beetroot 1Kg Pac", "PKT"], ["Fresh - Chef'S Mix 400G Satchet", "PKT"], ["Apples C/Pink Econo (1.5Kg Pack)", "PKT"],
    ["Apples Fuji 1.5Kg", "EA"], ["Apples G/Del 1.5 Kg", "EA"], ["Strawberries 250G", "EA"], ["Apples Top Red 6's", "EA"], ["Pineapple Each", "EA"], ["Eggs Standard Tray", "TRAY"],
    ["Mangoes Tray 4kg", "TRAY"], ["Pears Forelle J/Pack  Box 9Kg", "BOX"], ["Baby Gemsquash Box 4Kg", "BOX"], ["Grapes White Pnt 500G", "EA"], ["Butternut 10Kg", "EA"],
    ["Four Seasons Organic Peppermint 20 Bags", "EA"], ["Grapes Black 10 X 500G Pnt", "BOX"], ["Bakery foil 440x70m", null], ["Crushed Garlic 300G Tub", "TUB"],
    ["Freshpak Tea Bags 160S", "EA"], ["Quickbrew tea bag 250g", "EA"], ["Peaches 750G x 10 Tray", "TRAY"], ["Bakery Bread Bag", "BAG"],
  ] as [string, string | null][])("%s -> %s", (name, unit) => {
    expect(endUnit(name)).toBe(unit);
  });
  it("gives no unit when the description has none at its end, and then the catalogue unit is kept", () => {
    expect(endUnit("Thyme")).toBeNull();
    expect(endUnit("English Cucumbers - Generic")).toBeNull();
    expect(productUnit({ name: "Thyme", unit: "bunch" })).toBe("BUNCH");
    expect(productUnit({ name: "Apple Top Red Per Kg", unit: "BOX" })).toBe("KG");
  });
  it("plans catalogue fixes only where costing changes (KG/pack/box/head), never for pack synonyms", () => {
    const plan = planEndUnitFixes(
      [
        { id: "1", code: "0007", name: "Apple Top Red Per Kg", unit: "EA" },
        { id: "2", code: "0170", name: "Cabbage Red Head", unit: "KG" },
        { id: "3", code: "0566", name: "Grapes White Pnt 500G", unit: "PNT" },
        { id: "4", code: "0626", name: "Apples Fuji Mk4 18Kg Box", unit: "BOX" },
        { id: "5", code: "0001", name: "Thyme", unit: "BUNCH" },
        { id: "6", code: "0618", name: "Apples Fuji 1.5Kg", unit: "KG" },
      ],
      costUnitMatches
    );
    expect(plan.fixes.map((f) => [f.code, f.from, f.to])).toEqual([["0007", "EA", "KG"], ["0170", "KG", "HEAD"], ["0618", "KG", "EA"]]);
    expect(plan).toMatchObject({ unknown: 1, alreadyRight: 2 });
  });
});

let n = 0;
const row = (code: string, name: string, price: string): BookRow => ({ rowNumber: ++n, code, name, rawPrice: price, price, status: "VALID", problem: null, rounded: false });
const sell = (name: string, price: string): ReconciledRow => ({ ...row("x", name, price), outcome: "UNRESOLVED", match: null, flags: [] });
const BUY = [
  row("0007", "Apple Top Red Per Kg", "1.5000"), row("0667", "Apples Top Red Lse - Kg", "1.7200"), row("0668", "Apples Top Red Mk4 18Kg Box", "30.9600"), row("0663", "Apples Top Red 6's", "1.3200"),
  row("0006", "Apple G.Smith Per Kg", "1.3800"), row("0643", "Apples G/Smith Per Kg", "1.3800"), row("0642", "Apples G/Smith Mk4 18Kg Box", "24.9000"), row("0640", "Apples G/Smith 8 X 1.5Kg Econo", "14.7900"),
  row("0123", "Tomatoes -1Kg Pnt", "0.3500"), row("0125", "Tomatoes 500G", "0.2000"), row("0016", "Tomatoes Per Kg", "0.3000"),
  row("0558", "Grapes R/Seedless 500G Pnt", "3.0700"), row("0559", "Grapes Red Seedless J/P", "30.0000"),
];
const PRODUCTS: AuditProduct[] = BUY.map((r) => ({ id: `p-${r.code}`, code: r.code!, name: r.name, unit: r.code === "0668" || r.code === "0642" ? "BOX" : r.code === "0559" ? "BOX" : null }));
const product = (code: string) => PRODUCTS.find((p) => p.code === code)!;
const index = buildBookIndex([sell("APPLES T/R P/KG", "2.3010"), sell("APPLES G/S P/KG", "2.0000"), sell("TOMATOES PNT 1KG", "0.7000"), sell("GRAPES RED SEEDLESS 500G", "2.9500")], BUY, PRODUCTS);

const line = (p: Partial<AuditLineInput>): AuditLineInput => ({ orderLineId: `l${++n}`, orderId: "o", orderReference: "ORD-20261215-491A63ED", customerName: "TM", lineNumber: n, poDescription: "", lineUnit: "EA", quantity: "36.0000", product: null, currentPrice: null, currentCost: null, currentCostSource: null, costInUse: null, costInUseFrom: null, invoicedPrices: [], ...p });

describe("re-linking a line to the product that IS the PO item", () => {
  const tr = line({ poDescription: "APPLES T/R P/KG", lineUnit: "BOX", quantity: "36.0000", product: product("0668"), currentPrice: "2.3000", costInUse: "30.9600", costInUseFrom: "PRODUCT_COST" });
  it("does not guess when two per-kg products are the PO item at different costs (0007 at 1.50, 0667 at 1.72)", () => {
    const a = auditLine(tr, index);
    expect(a.relink).toBeNull();
    expect(a.cost.verdict).toBe("NEEDS_PERSON");
    expect(a.choices).toContain("0007 Apple Top Red Per Kg @1.5000/KG");
    expect(a.choices).toContain("0667 Apples Top Red Lse - Kg @1.7200/KG");
    expect(a.choices).not.toContain("0668");
  });
  it("re-links on a person's decision: product 0007, unit KG, cost exactly 1.50; quantity and price kept", () => {
    const a = auditLine(tr, index, "0007");
    expect(a.relink).toMatchObject({ product: { code: "0007" }, unit: "KG", how: "DECIDED" });
    expect(a.cost).toMatchObject({ verdict: "WRONG", book: "1.5000", current: "30.9600" });
    expect(willWrite(a.cost)).toBe(true);
    // the price is now checked against a per-kg line: 2.30 vs the book's 2.301 is rounding
    expect(a.price).toMatchObject({ verdict: "OK" });
  });
  it("G/S: 0006 and 0643 both match (both 1.38): a person chooses; 0643 gives 1.38 per KG", () => {
    const gs = line({ poDescription: "APPLES G/S P/KG", lineUnit: "BOX", quantity: "18.0000", product: product("0642"), currentPrice: "2.0000", costInUse: "24.9000", costInUseFrom: "PRODUCT_COST" });
    expect(auditLine(gs, index).cost.verdict).toBe("NEEDS_PERSON");
    expect(auditLine(gs, index, "0643")).toMatchObject({ relink: { product: { code: "0643" }, unit: "KG" }, cost: { book: "1.3800" } });
  });
  it("refuses a decision that sells the item differently from the PO (a box for a per-kg PO line)", () => {
    const a = auditLine(tr, index, "0640");
    expect(a.relink).toBeNull();
    expect(a.cost.reason).toMatch(/decision refused/);
  });
  it("re-links automatically when exactly one book item is the PO item (TOMATOES PNT 1KG -> 0123 at 0.35)", () => {
    const a = auditLine(line({ poDescription: "TOMATOES PNT 1KG", lineUnit: "PNT", product: product("0125"), currentPrice: "0.7000", costInUse: "0.2000", costInUseFrom: "PRODUCT_COST" }), index);
    expect(a.relink).toMatchObject({ product: { code: "0123" }, unit: "PNT", how: "AUTO" });
    expect(a.cost).toMatchObject({ verdict: "WRONG", book: "0.3500" });
  });
  it("re-links a 500G punnet line booked as the J/P box in KG to the punnet, with the punnet's unit", () => {
    const a = auditLine(line({ poDescription: "GRAPES RED SEEDLESS 500G", lineUnit: "KG", quantity: "30.0000", product: product("0559"), currentPrice: "2.9500", costInUse: "3.2300", costInUseFrom: "ORDER_LINE" }), index);
    expect(a.relink).toMatchObject({ product: { code: "0558" }, unit: "PNT" });
    expect(a.cost.book).toBe("3.0700");
  });
  it("also looks for the PO item when the line's box product has no row in the book", () => {
    const idx = buildBookIndex([], BUY.filter((r) => r.code !== "0559"), PRODUCTS);
    const a = auditLine(line({ poDescription: "GRAPES RED SEEDLESS 500G", lineUnit: "KG", quantity: "30.0000", product: product("0559"), currentPrice: "2.9500" }), idx);
    expect(a.relink).toMatchObject({ product: { code: "0558" } });
    expect(a.cost.book).toBe("3.0700");
  });
  it("keeps the line's own product when it is the PO item, at its exact Avg_Cost", () => {
    const a = auditLine(line({ poDescription: "APPLE TOP RED PER KG", lineUnit: "KG", product: product("0007"), costInUse: "1.6100", costInUseFrom: "ORDER_LINE", currentCost: "1.6100" }), index);
    expect(a.relink).toBeNull();
    expect(a.cost).toMatchObject({ verdict: "WRONG", book: "1.5000" });
  });
});

describe("selling price rounding", () => {
  it("treats a difference under half a cent as rounding (book 2.501, PO 2.50), not a wrong price", () => {
    const idx = buildBookIndex([sell("CHEFS MIX 400G", "2.5010"), sell("MANGO LOOSE PER KG", "1.5000")], []);
    expect(auditLine(line({ poDescription: "CHEFS MIX 400G", lineUnit: "PKT", currentPrice: "2.5000" }), idx).price).toMatchObject({ verdict: "OK", reason: expect.stringContaining("rounding") });
    expect(auditLine(line({ poDescription: "MANGO LOOSE PER KG", lineUnit: "KG", currentPrice: "2.0000" }), idx).price.verdict).toBe("WRONG");
  });
});
