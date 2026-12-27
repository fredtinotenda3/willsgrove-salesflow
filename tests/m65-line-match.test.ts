import { describe, expect, it } from "vitest";
import { indexCatalogue } from "@/lib/pricing/price-book-core";
import { planOrderFix, type FixLine } from "@/lib/sap-catalogue/core";
import { matchLine, quantityIsInUnit, type MatchContext } from "@/lib/sap-catalogue/line-match";

/** Wordings and products as they appear on real TM orders. */
const products: [string, string, string][] = [
  ["0003", "Apple Fuji Per Kg", "KG"], ["0624", "Apples Fuji Kg", "KG"], ["0618", "Apples Fuji 1.5Kg", "PKT"], ["0626", "Apples Fuji Mk4 18Kg Box", "BOX"],
  ["0059", "Red Pepper Per Kg", "KG"], ["0293", "Pepper Red Per Kg", "KG"], ["0195", "Pak Choi Pkt", "PKT"], ["0727", "Blueberries 125G Pnt", "PNT"], ["0192", "Lettuce Head", "EA"],
];
const index = indexCatalogue(products.map(([code, name, unit]) => ({ id: code, code, name, unit })));
const prices: Record<string, string> = { "0624": "2.00", "0618": "2.75", "0626": "36.00", "0059": "1.80", "0293": "1.20", "0195": "1.41", "0192": "0.75" };
const ctx: MatchContext = { index, invoiced: new Set(["0624", "0618", "0626", "0059", "0293", "0195", "0192"]), priceOf: (c) => prices[c] ?? null, alias: null };

describe("M65 which SAP product a line means", () => {
  it("keeps a fitting product, and a person's link under another name", () => {
    expect(matchLine("APPLES FUJI 1.5KG", "0618", "2.75", ctx)).toEqual({ kind: "KEEP" });
    expect(matchLine("CABBAGE:PACK CHOI-HEAD", "0195", "1.41", ctx)).toEqual({ kind: "KEEP" });
  });
  it("uses the code SAP invoices when two codes are one item", () => {
    expect(matchLine("APPLE FUJI P/KG", "0003", "2.00", ctx)).toMatchObject({ kind: "USE", code: "0624" });
  });
  it("replaces a contradicting product only with a certain one", () => {
    expect(matchLine("APPLE FUJI P/KG", "0626", "2.00", ctx)).toMatchObject({ kind: "USE", code: "0624" });
    expect(matchLine("BLUE BERRIES 500G", "0727", "0.83", ctx)).toMatchObject({ kind: "ASK", why: expect.stringContaining("500 G vs 125 G") });
  });
  it("tells twins apart by price, and asks when that does not settle it", () => {
    expect(matchLine("PEPPER RED P/KG", null, "1.20", ctx)).toMatchObject({ kind: "USE", code: "0293" });
    expect(matchLine("PEPPER RED P/KG", null, "2.00", ctx).kind).toBe("ASK");
  });
  it("reads whether the quantity already counts the product's unit", () => {
    expect(quantityIsInUnit("APPLES FUJI 1.5KG", "PKT", null, null)).toBe(true);
    expect(quantityIsInUnit("APPLES FUJI P/KG", "PKT", "2.75", "2.75")).toBe(false);
    expect([quantityIsInUnit("LETTUCE", "EA", "0.75", "0.75"), quantityIsInUnit("LETTUCE", "EA", "3.00", "0.75")]).toEqual([true, false]);
  });
});

describe("M65 correcting every order", () => {
  const line = (p: Partial<FixLine>): FixLine => ({ id: "l1", lineNumber: 1, wording: "APPLES FUJI 1.5KG", code: "0618", quantity: "80", unit: "KG", price: "2.60", customerPrice: "2.60", match: { kind: "KEEP" }, ...p });
  const system = { product: (c: string) => { const p = products.find(([x]) => x === c); return p && { description: p[1], unit: p[2] }; }, price: (c: string) => (prices[c] ? { price: prices[c]!, own: false } : undefined) };
  const plan = (customerName: string, lines: FixLine[]) => planOrderFix({ locked: false, dispatched: false, customerCode: "C", customerName, lines, invoiceLines: [] }, { products: new Map(), prices: new Map() }, system);

  it("sets unit and list price on a TM order for a product on no invoice file", () => {
    expect(plan("TM A", [line({})]).fixes).toMatchObject([{ unit: "PKT", price: "2.75", relinkFrom: null, proof: "price list" }]);
  });
  it("links an unlinked line, and keeps another customer's own price", () => {
    const p = plan("A Hotel", [line({ code: null, unit: "PKT", price: "3.10", match: { kind: "USE", code: "0618", why: "x" } })]);
    expect(p.fixes).toMatchObject([{ relinkFrom: "none", code: "0618", price: null }]);
    expect(p.kept).toBe(1);
    expect(plan("A Hotel", [line({ unit: "PKT", price: null, customerPrice: null })]).fixes).toMatchObject([{ price: "2.75" }]);
  });
  it("asks instead of putting one product on two lines", () => {
    const p = plan("TM A", [line({ unit: "PKT", price: "2.75" }), line({ id: "l2", lineNumber: 2, code: null, match: { kind: "USE", code: "0618", why: "x" } })]);
    expect([p.fixes, p.ask[0]!.why]).toEqual([[], expect.stringContaining("already on another line")]);
  });
});
