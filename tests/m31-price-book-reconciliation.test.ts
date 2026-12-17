import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import {
  checkBookPrice,
  checkUnit,
  compare,
  coverage,
  crossCheckFlags,
  describe as describeName,
  detectBookLayout,
  indexCatalogue,
  matchRow,
  readBookRows,
  reconcileBook,
  summariseBook,
  wrongBookReason,
  type BookRow,
  type CatalogueProduct,
} from "@/lib/pricing/price-book-core";
import { readPriceBook } from "@/lib/pricing/sheet-file";
import { lineFinancials, orderFinancials } from "@/lib/pricing/line-financials";
import { computeOrderPricing } from "@/lib/order-pricing";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { proposedUnitCorrections } from "@/lib/pricing/price-book-report";

/** Milestone 31 -- price-book reconciliation, price-source integrity and order financials (pure; no database). */

const P = (code: string, name: string, unit: string | null): CatalogueProduct => ({ id: `id-${code}`, code, name, unit });
const SELL = { codeIsSap: false, allowEquivalents: true } as const;
const BUY = { codeIsSap: true, allowEquivalents: false } as const;
const row = (name: string, code: string | null = null) => ({ name, code });

// A small catalogue written the way the real SAP catalogue writes these items.
const catalogue = [
  P("0005", "Apple Royal Gala  Per Kg", "KG"),
  P("0651", "Apples R/Gala 1Kg", "KG"),
  P("0639", "Apples G/Smith 1Kg", "KG"),
  P("0643", "Apples G/Smith Per Kg", "KG"),
  P("0006", "Apple G.Smith Per Kg", "KG"),
  P("0620", "Apples Fuji 1Kg Pkt", "PKT"),
  P("0007", "Apple Top Red Per Kg", "KG"),
  P("0166", "Cabbage - Half", "EA"),
  P("0168", "Cabbage Head", "KG"),
  P("0346", "Baby Corn 250G", "EA"),
  P("0347", "Baby Corn 500G", "EA"),
  P("0344", "Baby Corn 100G", "EA"),
  P("0122", "Tomatoes 1Kg", "KG"),
  P("0016", "Tomatoes Per Kg", "KG"),
  P("0616", "Apples Each", "EA"),
  P("0645", "Apples Local 1Kg", "KG"),
  P("0239", "Fine Beans 250G Pnt", "PNT"),
  P("0682", "Pears Forelle Kg", "KG"),
  P("0030", "Pears Forelle Per Kg", "KG"),
  P("0618", "Apples Fuji 1.5Kg", "KG"),
  P("0622", "Apples Fuji 8 X 1.5Kg Econo", "BOX"),
  P("0193", "Lettuce Pnt", "PNT"),
  P("0192", "Lettuce Head", "KG"),
  P("0182", "Tsunga - Cater Bunch", "BUNCH"),
];
const index = indexCatalogue(catalogue);
const m = (name: string, opts: typeof SELL | typeof BUY = SELL, code: string | null = null, aliases?: Map<string, string>) => matchRow(index, row(name, code), { ...opts, aliases });

describe("book prices are decimal strings, never floats", () => {
  it("reads spreadsheet numbers without binary noise and rounds a 5th decimal half-up", () => {
    expect(checkBookPrice(2.3010000000000002)).toMatchObject({ ok: true, value: "2.3010", rounded: false });
    expect(checkBookPrice(0.531)).toMatchObject({ ok: true, value: "0.5310" });
    expect(checkBookPrice("1.23455")).toMatchObject({ ok: true, value: "1.2346", rounded: true });
    expect(checkBookPrice("1.23454")).toMatchObject({ ok: true, value: "1.2345", rounded: true });
    expect(checkBookPrice(" $1,234.5 ")).toMatchObject({ ok: true, value: "1234.5000" });
    expect(checkBookPrice(265)).toMatchObject({ ok: true, value: "265.0000" });
  });
  it("rejects missing, zero, negative, placeholder and malformed prices", () => {
    expect(checkBookPrice(null)).toMatchObject({ ok: false, reason: "MISSING" });
    expect(checkBookPrice("")).toMatchObject({ ok: false, reason: "MISSING" });
    expect(checkBookPrice(0)).toMatchObject({ ok: false, reason: "ZERO" });
    expect(checkBookPrice(-1.5)).toMatchObject({ ok: false, reason: "NEGATIVE" });
    expect(checkBookPrice(0.001)).toMatchObject({ ok: false, reason: "PLACEHOLDER" });
    expect(checkBookPrice(0.021)).toMatchObject({ ok: false, reason: "PLACEHOLDER" });
    expect(checkBookPrice("1.2.3")).toMatchObject({ ok: false, reason: "NOT_A_NUMBER" });
    expect(checkBookPrice("abc")).toMatchObject({ ok: false, reason: "NOT_A_NUMBER" });
    expect(checkBookPrice(Number.NaN)).toMatchObject({ ok: false, reason: "NOT_A_NUMBER" });
  });
});

describe("the two books are recognised and never mixed", () => {
  const buyingHeaders = ["ItemCode", "Description", "Item_Group", "WhsCode", "Total_Qty", "Avg_Selling_Price", "Avg_Cost"];
  const sellingHeaders = ["Order Code", "Name", "Supplier", "Nett Cost"];
  it("the buying book reads Avg_Cost and never Avg_Selling_Price; its ItemCode is a SAP code", () => {
    const l = detectBookLayout(buyingHeaders)!;
    expect(l.signature).toBe("BUYING_BOOK");
    expect(l.priceColumn).toBe(6);
    expect(l.codeIsSap).toBe(true);
    expect(l.ignoredColumns.map((c) => c.header)).toEqual(["Avg_Selling_Price"]);
  });
  it("the selling book reads Nett Cost; its Order Code is the retailer's, not a SAP code", () => {
    const l = detectBookLayout(sellingHeaders)!;
    expect(l.signature).toBe("SELLING_BOOK");
    expect(l.priceColumn).toBe(3);
    expect(l.codeIsSap).toBe(false);
  });
  it("refuses each book in the other tab", () => {
    expect(wrongBookReason(detectBookLayout(buyingHeaders)!, "SELLING")).toMatch(/Buying Costs book/);
    expect(wrongBookReason(detectBookLayout(sellingHeaders)!, "BUYING")).toMatch(/Selling Prices book/);
    expect(wrongBookReason(detectBookLayout(buyingHeaders)!, "BUYING")).toBeNull();
    expect(wrongBookReason(detectBookLayout(sellingHeaders)!, "SELLING")).toBeNull();
  });
  it("an .xlsx buying book: the cost comes from Avg_Cost even when Avg_Selling_Price is filled", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Sheet1");
    ws.addRow(buyingHeaders);
    ws.addRow(["0003", "Apple Fuji Per Kg", "Fruits", "Harare", 24.75, 2.03, 1.4]);
    ws.addRow(["0004", "Apple Top Red Loose Per Kg", "Fruits", "Harare", 1, 2.3, null]);
    const book = await readPriceBook(new Uint8Array(await wb.xlsx.writeBuffer()), "b.xlsx");
    expect(book.ok).toBe(true);
    if (!book.ok) return;
    expect(book.rows[0]).toMatchObject({ code: "0003", price: "1.4000", status: "VALID", rowNumber: 2 });
    // No cost in the book: missing, NOT the selling price beside it.
    expect(book.rows[1]).toMatchObject({ price: null, status: "INVALID_PRICE" });
    expect(book.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe("duplicate and conflicting rows", () => {
  const layoutSell = detectBookLayout(["Order Code", "Name", "Supplier", "Nett Cost"])!;
  const layoutBuy = detectBookLayout(["ItemCode", "Description", "Avg_Cost"])!;
  const t = (rows: unknown[][]) => rows.map((cells, i) => ({ cells, at: i + 2 }));
  it("same name twice: same price counted once, different prices both held", () => {
    const same = readBookRows(t([["1", "LEMONS P/KG", "W", 1.5], ["2", "Lemons  p/kg", "W", 1.5]]), layoutSell);
    expect(same.map((r) => r.status)).toEqual(["VALID", "DUPLICATE_SAME_PRICE"]);
    const diff = readBookRows(t([["1", "LEMONS P/KG", "W", 1.5], ["2", "LEMONS P/KG", "W", 1.6]]), layoutSell);
    expect(diff.map((r) => r.status)).toEqual(["DUPLICATE_CONFLICT", "DUPLICATE_CONFLICT"]);
  });
  it("in a SAP-coded book, two items with the same description are NOT duplicates", () => {
    const rows = readBookRows(t([["0705", "Nectarines Per Kg", 1], ["0015", "Nectarines Per Kg", 1.2]]), layoutBuy);
    expect(rows.map((r) => r.status)).toEqual(["VALID", "VALID"]);
  });
  it("two rows that resolve to one product with different prices: the row naming the pack exactly keeps it", () => {
    const rows: BookRow[] = [
      { rowNumber: 1, code: null, name: "LETTUCE", rawPrice: "0.75", price: "0.7500", status: "VALID", problem: null, rounded: false },
      { rowNumber: 2, code: null, name: "LETTUCE PNT", rawPrice: "1.15", price: "1.1500", status: "VALID", problem: null, rounded: false },
    ];
    const out = reconcileBook(rows, index, SELL);
    expect(out[1]).toMatchObject({ outcome: "APPLY" });
    expect(out[1].match?.product?.code).toBe("0193");
    expect(out[0].outcome).toBe("CONFIRM");
  });
});

describe("recognising the same product written differently (directive examples)", () => {
  it("R/G = Royal Gala; P/KG = per kg; plain description beats grade variants", () => {
    expect(m("APPLES R/G P/KG")).toMatchObject({ confidence: "HIGH", method: "EXACT_IDENTITY", product: { code: "0005" } });
  });
  it("G/S = Granny Smith; catalogue duplicates of the same per-kg item all get the selling price", () => {
    const r = m("APPLES G/S P/KG");
    expect(r.confidence).toBe("HIGH");
    expect([r.product!.code, ...r.equivalents.map((e) => e.code)].sort()).toEqual(["0006", "0643"]);
  });
  it("the same duplicates in the BUYING book are not guessed between (each SAP item has its own cost)", () => {
    const r = m("APPLES G/S P/KG", BUY);
    expect(r.confidence).toBe("MEDIUM");
    expect(r.equivalents).toEqual([]);
  });
  it("Cabbage Half = 1/2 Cabbage = Cabbage / Half = ½ CABBAGE = ONE HALF CABBAGE", () => {
    for (const n of ["1/2 CABBAGE", "1/2  CABBAGE", "Cabbage / Half", "½ CABBAGE", "ONE HALF CABBAGE", "CABBAGE HALF"]) expect(m(n), n).toMatchObject({ confidence: "HIGH", product: { code: "0166" } });
  });
  it("Baby Corn 250G = Baby Corn 250 G = 0.25KG = 250GR; but never 500G", () => {
    for (const n of ["Baby Corn 250 G", "BABY CORN 250G", "BABY CORN 0.25KG", "baby corn 250gr"]) expect(m(n), n).toMatchObject({ confidence: "HIGH", product: { code: "0346" } });
    expect(m("BABY CORN 500G").product?.code).toBe("0347");
  });
  it("word order, plurals and spelling: BEANS FINE 250G-PTN = Fine Beans 250G Pnt; FORRELLE = Forelle", () => {
    expect(m("BEANS FINE 250G-PTN")).toMatchObject({ confidence: "HIGH", product: { code: "0239" } });
    expect(m("PEARS FORRELLE P/KG").confidence).toBe("HIGH");
  });
  it("P/KG, PER KG, /KG and a bare KG all mean per kilogram", () => {
    for (const n of ["APPLES T/R P/KG", "APPLES TOP RED PER KG", "APPLE TOP RED /KG", "APPLE T/R KG"]) expect(m(n), n).toMatchObject({ confidence: "HIGH", product: { code: "0007" } });
  });
  it("a 1 KG pack and a per-kg price are never matched automatically: a person decides (Tomatoes 1Kg vs Tomatoes P/KG)", () => {
    // Tomatoes P/KG has its own per-kg product: exact.
    expect(m("TOMATOES P/KG")).toMatchObject({ confidence: "HIGH", product: { code: "0016" } });
    // Where only the 1 KG pack exists, it is offered for confirmation, never applied.
    const idx = indexCatalogue([P("0651", "Apples R/Gala 1Kg", "KG"), P("0639", "Apples G/Smith 1Kg", "KG")]);
    const r = matchRow(idx, row("APPLES R/G P/KG"), SELL);
    expect(r.confidence).toBe("MEDIUM");
    expect(r.product?.code).toBe("0651");
    expect(r.reasons.join(" ")).toMatch(/1 KG pack vs per-kg/);
  });
});

describe("product identity is preserved (fuzzy is never careless)", () => {
  it("different varieties never match", () => {
    expect(compare(describeName("Apples R/Gala 1Kg"), describeName("Apples G/Smith 1Kg")).level).toBe("DIFFERENT");
    const idx = indexCatalogue([P("0639", "Apples G/Smith 1Kg", "KG")]);
    expect(matchRow(idx, row("APPLES R/G 1KG"), SELL).product).toBeNull();
  });
  it("different sizes never match", () => {
    expect(compare(describeName("Baby Corn 250G"), describeName("Baby Corn 500G")).level).toBe("DIFFERENT");
  });
  it("a fixed weight never matches a single piece: Apples 1Kg vs Apples Each", () => {
    expect(compare(describeName("Apples 1Kg"), describeName("Apples Each")).level).toBe("DIFFERENT");
    const idx = indexCatalogue([P("0616", "Apples Each", "EA")]);
    expect(matchRow(idx, row("APPLES 1KG"), SELL).product).toBeNull();
  });
  it("a case of packs never matches one pack", () => {
    expect(compare(describeName("APPLES FUJI 1.5KG"), describeName("Apples Fuji 8 X 1.5Kg Econo")).level).toBe("DIFFERENT");
  });
  it("colours, grades and preparation are identity: red cabbage is not cabbage, a cater bunch is not a bunch", () => {
    expect(compare(describeName("RED CABBAGE HEAD"), describeName("Cabbage Head")).level).toBe("DIFFERENT");
    expect(compare(describeName("TSUNGA BUNCH"), describeName("Tsunga - Cater Bunch")).level).toBe("DIFFERENT");
  });
  it("an ambiguous description (several sizes) is never resolved by the engine", () => {
    const r = m("BABY CORN PNT");
    expect(r.confidence).toBe("MEDIUM");
    expect(r.product).toBeNull();
    expect(r.suggestions.length).toBeGreaterThanOrEqual(3);
  });
  it("nothing similar -> LOW, unresolved", () => {
    expect(m("WHOLESALE LUNCH PACK")).toMatchObject({ confidence: "LOW", product: null });
  });
});

describe("units must fit before a price is HIGH", () => {
  it("1/2 cabbage on a KG product is held: the book prices one item", () => {
    const idx = indexCatalogue([P("0166", "Cabbage - Half", "KG")]);
    const r = matchRow(idx, row("1/2 CABBAGE"), SELL);
    expect(r).toMatchObject({ confidence: "MEDIUM", method: "EXACT_IDENTITY", product: { code: "0166" } });
    expect(r.unit).toMatchObject({ ok: false });
  });
  it("a 1.5 KG pack on a KG unit is held; a 1 KG pack on a KG unit is fine (price per pack = per kg)", () => {
    expect(m("APPLE FUJI 1.5KG").confidence).toBe("MEDIUM");
    expect(m("APPLES LOCAL 1KG")).toMatchObject({ confidence: "HIGH", product: { code: "0645" } });
  });
  it("no unit on the product -> never HIGH", () => {
    const d = describeName("Thyme");
    expect(checkUnit(d, d, null)).toMatchObject({ ok: false });
    expect(checkUnit(d, d, "KG")).toMatchObject({ ok: true }); // the name says nothing: the product's unit stands
  });
  it("proposes unit corrections only from the product's own description", () => {
    const rows = reconcileBook([{ rowNumber: 2, code: "0618", name: "Apples Fuji 1.5Kg", rawPrice: "2.53", price: "2.5300", status: "VALID", problem: null, rounded: false }], index, BUY);
    expect(proposedUnitCorrections(rows)).toContain('"0618","Apples Fuji 1.5Kg","KG","EA"');
  });
});

describe("the SAP code is authoritative for the buying book", () => {
  it("a code in the catalogue is HIGH", () => {
    expect(m("Apple Top Red Per Kg", BUY, "0007")).toMatchObject({ confidence: "HIGH", method: "SAP_CODE", product: { code: "0007" } });
  });
  it("a code NOT in the catalogue is never moved to another item by description", () => {
    const r = m("Apple Top Red Per Kg", BUY, "9999");
    expect(r).toMatchObject({ confidence: "LOW", product: null });
  });
  it("a code whose description contradicts the catalogue is held", () => {
    expect(m("Baby Corn 500G", BUY, "0346")).toMatchObject({ confidence: "MEDIUM", method: "SAP_CODE" });
  });
});

describe("confirmed names (aliases) are re-checked, never trusted blindly", () => {
  it("a confirmed name that contradicts the product is demoted to MEDIUM (TSUNGA BUNCH -> Cater Bunch)", () => {
    const aliases = new Map([["TSUNGA BUNCH", "id-0182"]]);
    expect(m("TSUNGA BUNCH", SELL, null, aliases)).toMatchObject({ confidence: "MEDIUM", method: "ALIAS" });
  });
  it("a confirmed name that agrees is HIGH (alias tier comes before description matching)", () => {
    const aliases = new Map([["ROYAL GALA APPLES PER KG", "id-0005"]]);
    expect(matchRow(index, row("Royal Gala Apples per kg"), { ...SELL, aliases })).toMatchObject({ confidence: "HIGH", method: "ALIAS", product: { code: "0005" } });
  });
  it("a confirmed name with no meaning in common is held for a person", () => {
    const aliases = new Map([["HOUSE CODE 77", "id-0005"]]);
    expect(matchRow(index, row("HOUSE CODE 77"), { ...SELL, aliases })).toMatchObject({ confidence: "MEDIUM", method: "ALIAS" });
  });
});

describe("names remembered before M31 only propose (the M20 import also saved unreviewed suggestions)", () => {
  it("an old name that agrees with the description changes nothing: the row is HIGH by its description", () => {
    const r = matchRow(index, row("APPLES R/G P/KG"), { ...SELL, legacyAliases: new Map([["APPLES R G P KG", "id-0005"]]) });
    expect(r).toMatchObject({ confidence: "HIGH", method: "EXACT_IDENTITY", product: { code: "0005" } });
  });
  it("an old name pointing elsewhere is held for a person, with both products shown", () => {
    const r = matchRow(index, row("APPLES R/G P/KG"), { ...SELL, legacyAliases: new Map([["APPLES R G P KG", "id-0651"]]) });
    expect(r).toMatchObject({ confidence: "MEDIUM", method: "ALIAS", product: { code: "0651" } });
    expect(r.suggestions[0].code).toBe("0005");
  });
  it("an old name for a row the description cannot match is a proposal, never applied (TSUNGA BUNCH -> Cater Bunch)", () => {
    const r = matchRow(index, row("TSUNGA BUNCH"), { ...SELL, legacyAliases: new Map([["TSUNGA BUNCH", "id-0182"]]) });
    expect(r).toMatchObject({ confidence: "MEDIUM", method: "ALIAS", product: { code: "0182" } });
    expect(r.reasons.join(" ")).toMatch(/contradict/);
  });
});

describe("selling and buying stay separate", () => {
  const sellRows: BookRow[] = [
    { rowNumber: 3, code: "100119", name: "APPLES T/R P/KG", rawPrice: "2.3", price: "2.3000", status: "VALID", problem: null, rounded: false },
    { rowNumber: 4, code: "100120", name: "TOMATOES P/KG", rawPrice: "0", price: null, status: "INVALID_PRICE", problem: "the price is zero", rounded: false },
  ];
  const buyRows: BookRow[] = [
    { rowNumber: 2, code: "0007", name: "Apple Top Red Per Kg", rawPrice: "1.5", price: "1.5000", status: "VALID", problem: null, rounded: false },
    { rowNumber: 3, code: "0016", name: "Tomatoes Per Kg", rawPrice: "0.3", price: "0.3000", status: "VALID", problem: null, rounded: false },
    { rowNumber: 4, code: "0682", name: "Pears Forelle Kg", rawPrice: "", price: null, status: "INVALID_PRICE", problem: "no price in the book", rounded: false },
  ];
  const s = reconcileBook(sellRows, index, SELL);
  const b = reconcileBook(buyRows, index, BUY);
  it("each book carries its own value for the same product", () => {
    expect(s[0]).toMatchObject({ outcome: "APPLY", price: "2.3000" });
    expect(b[0]).toMatchObject({ outcome: "APPLY", price: "1.5000" });
    expect(s[0].match!.product!.id).toBe(b[0].match!.product!.id);
  });
  it("a missing selling price does not inherit the cost, and a missing cost does not inherit a price", () => {
    const cov = coverage(s, b);
    const tomato = "id-0016";
    expect(cov.buying.has(tomato)).toBe(true);
    expect(cov.selling.has(tomato)).toBe(false);
    expect(cov.buyingOnly).toContain(tomato);
    expect(b[2]).toMatchObject({ outcome: "INVALID", price: null });
  });
  it("order price resolution reads only selling prices, and cost resolution only buying costs (source guard)", () => {
    const price = readFileSync("lib/order-price-resolution.ts", "utf8");
    const cost = readFileSync("lib/order-cost-resolution.ts", "utf8");
    expect(price).not.toMatch(/productCost/);
    expect(cost).not.toMatch(/priceListEntry|customerProductPrice/);
    expect(cost).toMatch(/productCost/);
    expect(price).toMatch(/priceListEntry/);
  });
  it("a selling price far below or above the verified cost is held; a small loss is only flagged", () => {
    const rows = reconcileBook([
      { rowNumber: 1, code: null, name: "APPLES T/R P/KG", rawPrice: "0.32", price: "0.3200", status: "VALID", problem: null, rounded: false },
      { rowNumber: 2, code: null, name: "TOMATOES P/KG", rawPrice: "0.45", price: "0.4500", status: "VALID", problem: null, rounded: false },
    ], index, SELL);
    crossCheckFlags(rows, new Map([["id-0007", "2.0900"], ["id-0016", "0.5000"]]));
    expect(rows[0].outcome).toBe("CONFIRM");
    expect(rows[1].outcome).toBe("APPLY");
    expect(rows[1].flags[0]).toMatch(/below the buying cost/);
  });
  it("every row gets exactly one outcome", () => {
    const sum = summariseBook(b);
    expect(sum.apply + sum.confirm + sum.unresolved + sum.invalid + sum.duplicates + sum.conflicts).toBe(sum.records);
  });
});

describe("order-line financial mathematics", () => {
  it("the directive's example: 10 x 265 sell, 10 x 140 cost", () => {
    const f = lineFinancials("10", "265", "140");
    expect(f).toEqual({ sellingTotal: "2650.0000", buyingTotal: "1400.0000", grossContribution: "1250.0000", grossContributionPercent: "47.169811" });
    // Independent check: 1250 / 2650 = 0.471698113... -> 47.169811%
    expect(Math.abs(Number(f.grossContributionPercent) - (1250 / 2650) * 100)).toBeLessThan(1e-6);
  });
  it("fractional quantities round once, half-up, exactly like the order pages", () => {
    expect(lineFinancials("2.5", "1.3333", "0.5").sellingTotal).toBe("3.3333"); // 3.33325 -> 3.3333
    expect(lineFinancials("0.5", "0.0001", null).sellingTotal).toBe("0.0001"); // 0.00005 -> 0.0001 (the old preview truncated to 0)
    expect(lineFinancials("1.125", "2.22", "1.11")).toMatchObject({ sellingTotal: "2.4975", buyingTotal: "1.2488", grossContribution: "1.2487" });
  });
  it("matches lib/order-pricing.ts line subtotals on many values (displayed = derived)", () => {
    let seed = 42;
    const rnd = (max: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648) % max);
    for (let i = 0; i < 500; i += 1) {
      const q = `${rnd(1000)}.${String(rnd(10000)).padStart(4, "0")}`;
      const p = `${rnd(500)}.${String(rnd(10000)).padStart(4, "0")}`;
      expect(lineFinancials(q, p, null).sellingTotal).toBe(computeOrderPricing([{ quantity: q, unitPrice: p, vatRatePercent: null }]).lines[0].subtotal);
    }
  });
  it("large values stay exact", () => {
    expect(lineFinancials("1000000", "9999.9999", "9999.9998")).toMatchObject({ sellingTotal: "9999999900.0000", buyingTotal: "9999999800.0000", grossContribution: "100.0000" });
  });
  it("zero selling total: no percentage; a loss is negative", () => {
    expect(lineFinancials("0", "5", "3")).toMatchObject({ sellingTotal: "0.0000", grossContribution: "0.0000", grossContributionPercent: null });
    expect(lineFinancials("2", "1", "1.5")).toMatchObject({ grossContribution: "-1.0000", grossContributionPercent: "-50.000000" });
  });
  it("missing or malformed values are never treated as zero", () => {
    expect(lineFinancials("10", null, "140")).toEqual({ sellingTotal: null, buyingTotal: "1400.0000", grossContribution: null, grossContributionPercent: null });
    expect(lineFinancials("10", "265", "")).toMatchObject({ buyingTotal: null, grossContribution: null });
    for (const bad of ["-1", "abc", "1.23456", "1e3", " "]) expect(lineFinancials(bad, "1", "1").sellingTotal, bad).toBeNull();
  });
  it("an order with a missing cost reports a partial contribution over complete lines only", () => {
    const f = orderFinancials([
      { quantity: "10", unitPrice: "265", unitCost: "140" },
      { quantity: "3", unitPrice: "2", unitCost: null },
    ]);
    expect(f).toMatchObject({ sellingTotal: "2656.0000", buyingTotal: "1400.0000", grossContribution: "1250.0000", contributionSellingBase: "2650.0000", grossContributionPercent: "47.169811", linesWithoutCost: 1, complete: false });
  });
});

// ---------------------------------------------------------------------------
// The real books (run when they are present in business-data/prices)
// ---------------------------------------------------------------------------

const CATALOGUE = "business-data/products_with_units_corrected.csv";
const SELLING = "business-data/prices/willsgroove_price_book.xlsx";
const BUYING = "business-data/prices/Willsgrove_Buying_costs_price_book.xlsx";

function realCatalogue() {
  const rows = parseCsvRecords(stripBom(readFileSync(CATALOGUE, "utf8")));
  return indexCatalogue(rows.slice(1).filter((r) => r[0]).map((r) => ({ id: r[0], code: r[0], name: r[1], unit: (r[4] ?? "").trim().toUpperCase() || null })));
}

describe.skipIf(!existsSync(CATALOGUE) || !existsSync(SELLING))("the supplied Selling Prices book against the catalogue", () => {
  it("reconciles every row with one outcome and the known products correctly", async () => {
    const book = await readPriceBook(readFileSync(SELLING), "willsgroove_price_book.xlsx");
    expect(book.ok).toBe(true);
    if (!book.ok) return;
    expect(book.layout.signature).toBe("SELLING_BOOK");
    const rows = reconcileBook(book.rows, realCatalogue(), SELL);
    const s = summariseBook(rows);
    expect(s.records).toBe(235);
    expect(s.apply + s.confirm + s.unresolved + s.invalid + s.duplicates + s.conflicts).toBe(235);
    const at = (n: number) => rows.find((r) => r.rowNumber === n)!;
    expect(at(18)).toMatchObject({ name: "APPLES R/G P/KG", outcome: "APPLY" });
    expect(at(18).match!.product!.code).toBe("0005");
    expect(at(4).match!.product!.code).toBe("0166"); // 1/2 CABBAGE = Cabbage - Half (held: catalogue unit KG)
    expect(at(4).outcome).toBe("CONFIRM");
    expect(at(36)).toMatchObject({ outcome: "INVALID" }); // BABY SPINACH 0.001
    // Every HIGH selling row has a unit that fits and prices each product once.
    const seen = new Set<string>();
    for (const r of rows.filter((x) => x.outcome === "APPLY")) {
      expect(r.match!.unit?.ok, r.name).toBe(true);
      for (const id of [r.match!.product!.id, ...r.match!.equivalents.map((e) => e.id)]) {
        expect(seen.has(id), `${r.name} ${id}`).toBe(false);
        seen.add(id);
      }
    }
  });
});

describe.skipIf(!existsSync(CATALOGUE) || !existsSync(BUYING))("the supplied Buying Costs book against the catalogue", () => {
  it("matches only by SAP code and holds every unit contradiction", async () => {
    const book = await readPriceBook(readFileSync(BUYING), "Willsgrove_Buying_costs_price_book.xlsx");
    expect(book.ok).toBe(true);
    if (!book.ok) return;
    const rows = reconcileBook(book.rows, realCatalogue(), BUY);
    expect(rows).toHaveLength(350);
    expect(rows.filter((r) => r.outcome === "APPLY").every((r) => r.match!.method === "SAP_CODE" && r.match!.product!.code === r.code)).toBe(true);
    expect(rows.find((r) => r.code === "0003")).toMatchObject({ outcome: "APPLY", price: "1.4000" });
    expect(rows.find((r) => r.code === "7358")).toMatchObject({ outcome: "UNRESOLVED" }); // not in the catalogue
    expect(rows.find((r) => r.code === "0618")).toMatchObject({ outcome: "CONFIRM" }); // 1.5 KG pack, catalogue unit KG
  });
});
