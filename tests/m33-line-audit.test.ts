import { describe, it, expect } from "vitest";
import { auditLine, auditCsv, bookFitsLine, buildBookIndex, summariseAudit, willWrite, wordingKey, type AuditLineInput } from "@/lib/pricing/line-audit-core";
import { describe as attrs, type BookRow, type ReconciledRow } from "@/lib/pricing/price-book-core";

/**
 * Milestone 33 -- order-line audit against the two price books. Book rows below are real rows from
 * willsgroove_Selling_price_book.xlsx and Willsgrove_Buying_costs_price_book.xlsx; the lines are the PO wording and
 * units found on the orders of trip TRP-20261215-61DC2789 (line-unit-mismatches.csv).
 */

let n = 0;
const row = (code: string | null, name: string, price: string, status: BookRow["status"] = "VALID"): BookRow => ({ rowNumber: ++n, code, name, rawPrice: price, price, status, problem: null, rounded: false });
const sell = (code: string, name: string, price: string, productId?: string): ReconciledRow => ({
  ...row(code, name, price),
  outcome: productId ? "APPLY" : "UNRESOLVED",
  match: productId ? { confidence: "HIGH", method: "ALIAS", product: { id: productId, code: "x", name, unit: "EA" }, equivalents: [], suggestions: [], reasons: [], unit: { ok: true, note: null } } : null,
  flags: [],
});

const SELLING = [
  sell("110001", "APPLE FUJI 1.5KG", "2.7500"),
  sell("100467", "TOMATOES PNT 500G", "0.4000"),
  sell("100468", "TOMATOES PNT 1KG", "0.7000"),
  sell("100742", "STRAWBERRIES 250G", "2.0000", "p-0723"),
  sell("100638", "APRICOT PNT 500G", "0.3210"),
  sell("100011", "APPLES TOP RED ECONO", "3.4000"),
  sell("100282", "RED CABBAGE EACH", "0.5000"),
];
const BUYING = [
  row("0618", "Apples Fuji 1.5Kg", "2.5300"),
  row("0125", "Tomatoes 500G", "0.2000"),
  row("0723", "Strawberries 250G", "1.2500"),
  row("0693", "Apricots 500G", "2.0900"),
  row("0662", "Apples Top Red 8 X 1.5Kg Econo", "21.5500"),
  row("0170", "Cabbage Red Head", "0.3500"),
  row("0344", "Baby Corn 100G", "1.3500"),
  row("0235", "English Cucumbers - Generic", "0.3000"),
];
const index = buildBookIndex(SELLING, BUYING);

const P = {
  fuji: { id: "p-0618", code: "0618", name: "Apples Fuji 1.5Kg", unit: "KG" },
  tomato: { id: "p-0125", code: "0125", name: "Tomatoes 500G", unit: "EA" },
  straw: { id: "p-0723", code: "0723", name: "Strawberries 250G", unit: "EA" },
  apricot: { id: "p-0693", code: "0693", name: "Apricots 500G", unit: "EA" },
  topRed: { id: "p-0662", code: "0662", name: "Apples Top Red 8 X 1.5Kg Econo", unit: "BOX" },
  cabbage: { id: "p-0170", code: "0170", name: "Cabbage Red Head", unit: "KG" },
  babyCorn: { id: "p-0344", code: "0344", name: "Baby Corn 100G", unit: "EA" },
  cucumber: { id: "p-0235", code: "0235", name: "English Cucumbers - Generic", unit: "KG" },
};

const line = (p: Partial<AuditLineInput>): AuditLineInput => ({
  orderLineId: `l${++n}`,
  orderId: "o1",
  orderReference: "ORD-20261215-491A63ED",
  customerName: "TM Supermarket - PnP Masvingo",
  lineNumber: n,
  poDescription: "",
  lineUnit: "EA",
  quantity: "10.0000",
  product: null,
  currentPrice: null,
  currentCost: null,
  currentCostSource: null,
  costInUse: null,
  costInUseFrom: null,
  invoicedPrices: [],
  ...p,
});

describe("selling price", () => {
  it("takes the book row named exactly as the PO line (the TM price book and TM's POs share names)", () => {
    const a = auditLine(line({ poDescription: "APPLE FUJI 1.5KG", lineUnit: "PKT", product: P.fuji, currentPrice: "2.7500" }), index);
    expect(a.price).toMatchObject({ verdict: "OK", method: "PO_NAME", book: "2.7500" });
  });
  it("corrects a wrong price, and fills a missing one", () => {
    expect(auditLine(line({ poDescription: "TOMATOES PNT 1KG", lineUnit: "PNT", product: P.tomato, currentPrice: "0.4000" }), index).price).toMatchObject({ verdict: "WRONG", book: "0.7000" });
    expect(auditLine(line({ poDescription: "TOMATOES PNT 500G", lineUnit: "PNT", product: P.tomato, currentPrice: null }), index).price).toMatchObject({ verdict: "MISSING", book: "0.4000" });
  });
  it("uses a HIGH product match only when the book wording is the same item as the PO wording", () => {
    expect(auditLine(line({ poDescription: "Strawberries - 250 g", lineUnit: "PNT", product: P.straw, currentPrice: "2.5000" }), index).price).toMatchObject({ verdict: "WRONG", method: "PRODUCT_MATCH", book: "2.0000" });
    expect(auditLine(line({ poDescription: "Strawberries 500G", lineUnit: "PNT", product: P.straw, currentPrice: "2.5000" }), index).price.verdict).toBe("NEEDS_PERSON");
  });
  it("never writes a price whose basis does not fit the line's unit", () => {
    const a = auditLine(line({ poDescription: "APPLE FUJI 1.5KG", lineUnit: "KG", product: P.fuji, currentPrice: "1.0000" }), index);
    expect(a.price.verdict).toBe("NEEDS_PERSON");
    expect(willWrite(a.price)).toBe(false);
    // UNSTATED wording ("APPLES TOP RED ECONO"): only in the product's own unit
    expect(auditLine(line({ poDescription: "APPLES TOP RED ECONO", lineUnit: "KG", product: P.topRed, currentPrice: "1.0000" }), index).price.verdict).toBe("NEEDS_PERSON");
  });
  it("does not change a price the customer was invoiced at in SAP", () => {
    const a = auditLine(line({ poDescription: "TOMATOES PNT 1KG", lineUnit: "PNT", product: P.tomato, currentPrice: "0.6500", invoicedPrices: ["0.6500"] }), index);
    expect(a.price.verdict).toBe("INVOICED");
    expect(willWrite(a.price)).toBe(false);
    // ...but when the invoice agrees with the book, the line is brought in line with it
    expect(auditLine(line({ poDescription: "TOMATOES PNT 1KG", lineUnit: "PNT", product: P.tomato, currentPrice: "0.6500", invoicedPrices: ["0.7000"] }), index).price.verdict).toBe("WRONG");
  });
  it("holds when two rows with the PO's name disagree", () => {
    const idx = buildBookIndex([sell("1", "LEEKS BUNCH", "0.9410"), sell("2", "LEEKS  BUNCH", "1.2000")], []);
    expect(auditLine(line({ poDescription: "Leeks Bunch", lineUnit: "BUNCH" }), idx).price.verdict).toBe("NEEDS_PERSON");
  });
  it("never takes a selling price from the Buying Costs book", () => {
    const a = auditLine(line({ poDescription: "Baby Corn 100G", lineUnit: "PNT", product: P.babyCorn, currentPrice: null }), index);
    expect(a.price.verdict).toBe("NO_BOOK");
    expect(a.price.book).toBeNull();
  });
});

describe("buying cost", () => {
  it("applies a pack cost to a pack line even when the catalogue product is (wrongly) per KG, without converting", () => {
    const a = auditLine(line({ poDescription: "APPLE FUJI 1.5KG", lineUnit: "PKT", product: P.fuji, currentCost: "2.7500", currentCostSource: "ENTERED", costInUse: "2.7500", costInUseFrom: "ORDER_LINE" }), index);
    expect(a.cost).toMatchObject({ verdict: "WRONG", book: "2.5300", method: "SAP_CODE" });
    expect(a.cost.book).not.toBe("3.7950"); // never 1.5 x a per-kg figure
  });
  it("never costs a line from a product of a different size: the line is re-linked, or left for a person", () => {
    // No other catalogue product known: left for a person, with the warning.
    const a = auditLine(line({ poDescription: "TOMATOES PNT 1KG", lineUnit: "PNT", product: P.tomato, costInUse: "0.2000", costInUseFrom: "PRODUCT_COST" }), index);
    expect(a.cost.verdict).toBe("NEEDS_PERSON");
    expect(a.relink).toBeNull();
    expect(a.flags.some((f) => f.startsWith("PRODUCT_DIFFERS_FROM_PO"))).toBe(true);
  });
  it("Milestone 34: takes the product's exact Avg_Cost when the PO wording differs only in words or a size on one side", () => {
    expect(auditLine(line({ poDescription: "RED CABBAGE EACH", lineUnit: "HEAD", product: P.cabbage }), index).cost).toMatchObject({ verdict: "MISSING", book: "0.3500" });
    expect(auditLine(line({ poDescription: "BABY CORN PNT", lineUnit: "PNT", product: P.babyCorn }), index).cost).toMatchObject({ verdict: "MISSING", book: "1.3500" });
    // ...but never a box cost on a per-kg line of a different item
    expect(auditLine(line({ poDescription: "APPLES TOP RED ECONO", lineUnit: "KG", product: P.topRed }), index).cost.verdict).toBe("NEEDS_PERSON");
  });
  it("refuses a cost when the line is in another kind of unit than the product (a per-KG cucumber on an EA line)", () => {
    const a = auditLine(line({ poDescription: "English Cucumbers - Generic", lineUnit: "EA", product: P.cucumber }), index);
    expect(a.cost.verdict).toBe("NEEDS_PERSON");
    expect(a.cost.reason).toMatch(/sold per KG/);
  });
  it("OK when the trip result already uses the book cost; corrects the line when only the line's own cost differs", () => {
    expect(auditLine(line({ poDescription: "Strawberries 250G", lineUnit: "PNT", product: P.straw, costInUse: "1.2500", costInUseFrom: "PRODUCT_COST" }), index).cost.verdict).toBe("OK");
    const a = auditLine(line({ poDescription: "Strawberries 250G", lineUnit: "PNT", product: P.straw, currentCost: "2.0000", costInUse: "1.2500", costInUseFrom: "PRODUCT_COST" }), index);
    expect(a.cost).toMatchObject({ verdict: "WRONG", current: "2.0000", book: "1.2500" });
  });
  it("needs a product: the SAP code is the only key into the Buying Costs book", () => {
    expect(auditLine(line({ poDescription: "Strawberries 250G", lineUnit: "PNT" }), index).cost.verdict).toBe("NEEDS_PERSON");
  });
  it("never takes a buying cost from the Selling Prices book", () => {
    const idx = buildBookIndex(SELLING, []);
    const a = auditLine(line({ poDescription: "APPLE FUJI 1.5KG", lineUnit: "PKT", product: P.fuji }), idx);
    expect(a.cost.verdict).toBe("NO_BOOK");
    expect(a.cost.book).toBeNull();
  });
});

describe("flags, summary and report", () => {
  it("flags a line that loses money after correction (the book's own apricot price is below its cost)", () => {
    const a = auditLine(line({ poDescription: "APRICOT PNT 500G", lineUnit: "PNT", product: P.apricot, currentPrice: "0.3210" }), index);
    expect(a.price.verdict).toBe("OK");
    expect(a.cost).toMatchObject({ verdict: "MISSING", book: "2.0900" });
    expect(a.flags.some((f) => f.startsWith("COST_ABOVE_PRICE"))).toBe(true);
  });
  it("counts corrections per line and writes a formula-safe CSV", () => {
    const audits = [
      auditLine(line({ poDescription: "TOMATOES PNT 1KG", lineUnit: "PNT", product: P.tomato, currentPrice: "0.4000" }), index),
      auditLine(line({ poDescription: "APPLE FUJI 1.5KG", lineUnit: "PKT", product: P.fuji, currentPrice: "2.7500", currentCost: "2.7500", costInUse: "2.7500", costInUseFrom: "ORDER_LINE" }), index),
      auditLine(line({ poDescription: "=HYPERLINK(1)", lineUnit: "EA" }), index),
    ];
    const s = summariseAudit(audits);
    expect(s).toMatchObject({ lines: 3, priceWrites: 1, costWrites: 1, linesCorrected: 2 });
    const csv = auditCsv(audits);
    expect(csv.split("\n")[0]).toContain("PRICE_VERDICT");
    expect(csv).toContain(`"'=HYPERLINK(1)"`);
  });
  it("matches wording and unit kinds as expected", () => {
    expect(wordingKey(" STIR FRY  MIX 400G")).toBe(wordingKey("Stir fry mix 400g"));
    expect(bookFitsLine(attrs("TOMATOES PNT 1KG"), "KG", "EA")).toEqual({ ok: true }); // a 1 KG pack on a KG line
    expect(bookFitsLine(attrs("Apples Fuji 1.5Kg"), "KG", "KG").ok).toBe(false);
    expect(bookFitsLine(attrs("Apples Fuji Per Kg"), "KG", "KG")).toEqual({ ok: true });
  });
});
