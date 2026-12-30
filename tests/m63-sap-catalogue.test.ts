import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { ALL, buildCatalogue, parseCatalogue, planOrderFix, pricePaid, pricesCsv, productsCsv, sapCode, soldUnit, unitForComparison, type FixInvoiceLine, type FixLine, type FixOrder, type InvoiceEvidence } from "@/lib/sap-catalogue/core";

const ev = (p: Partial<InvoiceEvidence>): InvoiceEvidence => ({ invoice: "HRE1", date: "2026-12-20", customerCode: "C1", customerName: "TM Supermarkets - A", currency: "USD", code: "0618", description: "Apples Fuji 1.5Kg", unit: "PKT", quantity: "10", unitPrice: "2.75", discount: "0", vat: "0", gross: "27.50", ...p });

describe("M63 catalogue from invoices", () => {
  it("takes SAP's unit, but a per-kg item printed EA stays KG", () => {
    expect([soldUnit("Oranges 4Kg Poc", "PKT"), soldUnit("Red Onion Per Kg", "EA"), soldUnit("Lettuce Head", "EA"), soldUnit("Pepper Red 300G", null)]).toEqual(["PKT", "KG", "EA", null]);
    expect([unitForComparison("Red Onion Per Kg", "EA", "KG"), unitForComparison("Red Onion Per Kg", "EA", "EA"), unitForComparison("Lettuce Head", "EA", "KG")]).toEqual(["KG", "EA", "EA"]);
  });

  it("uses what the customer pays when the line has VAT", () => {
    expect(pricePaid({ unitPrice: "0.91", vat: "2.82", discount: "0", gross: "21.00", quantity: "20" })).toBe("1.0500");
    expect(pricePaid({ unitPrice: "2.75", vat: "0", discount: "0", gross: "27.50", quantity: "10" })).toBe("2.7500");
  });

  it("keeps another customer's price to that customer, and the newest invoice wins", () => {
    const c = buildCatalogue([
      ev({ unitPrice: "2.60" }),
      ev({ invoice: "HRE2", date: "2026-12-22" }),
      ev({ invoice: "BYO3", date: "2026-12-23", customerCode: "H", customerName: "A Hotel", unitPrice: "5.60" }),
      ev({ invoice: "HRE4", date: "2026-12-23", customerCode: "S", customerName: "A Spar" }),
    ]);
    expect(c.prices.map((p) => [p.priceFor, p.price])).toEqual([[ALL, "2.7500"], ["H", "5.6000"]]);
    const later = buildCatalogue([ev({ invoice: "HRE9", date: "2026-12-26", unitPrice: "2.90" }), ev({ invoice: "HRE0", date: "2026-12-01", unitPrice: "1.00" })], c);
    expect(later.prices[0]).toMatchObject({ price: "2.9000", note: "was 2.7500 on 2026-12-22" });
  });

  it("reads its own files back, and codes Excel stripped of zeros", () => {
    const c = parseCatalogue(readFileSync("data/sap-catalogue/products.csv", "utf8"), readFileSync("data/sap-catalogue/selling-prices.csv", "utf8"));
    expect([c.products.length, c.prices.length]).toEqual([114, 152]);
    expect(parseCatalogue(productsCsv(c.products), pricesCsv(c.prices))).toEqual(c);
    expect(readFileSync("data/sap-catalogue/products.csv", "utf8").split(/\r?\n/)[0]).toBe("CODE,ITEM DESCRIPTION,BARCODE,ITEM GROUP,UNIT");
    expect(() => parseCatalogue(productsCsv([{ ...c.products[0]!, barcode: "6.02402E+11" }]), pricesCsv([]))).toThrow("Excel changed the barcode");
    expect([sapCode("3"), sapCode("0618"), sapCode("9336")]).toEqual(["0003", "0618", "9336"]);
    expect(() => parseCatalogue(productsCsv(c.products), pricesCsv([{ ...c.prices[0]!, code: "9999" }]))).toThrow("not in the products file");
  });

  it("counts a net and a head as one pack for costs, never a kilogram", () => {
    expect([costUnitMatches("NET", "PKT"), costUnitMatches("HEAD", "EA"), costUnitMatches("KG", "NET")]).toEqual([true, true, false]);
  });
});

describe("M63 order lines", () => {
  const cat = buildCatalogue([ev({}), ev({ code: "0668", description: "Apples Top Red Mk4 18Kg Box", unit: "BOX", unitPrice: "41.40" })]);
  const maps = { products: new Map(cat.products.map((p) => [p.code, p])), prices: new Map(cat.prices.map((p) => [`${p.priceFor}|${p.code}`, p])) };
  const line = (p: Partial<FixLine>): FixLine => ({ id: "l1", lineNumber: 1, wording: "APPLES FUJI 1.5KG", code: "0618", quantity: "80", unit: "EA", price: "2.75", customerPrice: "2.75", ...p });
  const inv = (p: Partial<FixInvoiceLine>): FixInvoiceLine => ({ id: "i1", invoice: "HRE1", orderLineId: null, settled: false, code: "0618", description: "Apples Fuji 1.5Kg", quantity: "80", unit: "PKT", price: "2.7500", ...p });
  const plan = (p: Partial<FixOrder>) => planOrderFix({ locked: false, dispatched: false, customerCode: "C1", customerName: "TM A", lines: [line({})], invoiceLines: [], ...p }, maps);

  it("corrects the unit's name without an invoice, and the price only when it is close", () => {
    expect(plan({ lines: [line({ price: "2.60" })] }).fixes).toMatchObject([{ unit: "PKT", price: "2.7500", relinkFrom: null }]);
    const wrong = plan({ lines: [line({ code: "0668", unit: "BOX" })] });
    expect([wrong.fixes.length, wrong.ask[0]!.why]).toEqual([0, expect.stringContaining("is it the right product?")]);
    expect(plan({ customerName: "A Hotel", lines: [line({ unit: "PKT", price: "3.50" })] }).fixes).toEqual([]);
  });

  it("turns KG into packs only when the PO counts packs or the invoice has the same quantity", () => {
    expect(plan({ lines: [line({ unit: "KG", wording: "APPLES FUJI P/KG" })] })).toMatchObject({ fixes: [], ask: [{ why: expect.stringContaining("check the quantity") }] });
    expect(plan({ lines: [line({ unit: "KG" })], invoiceLines: [inv({ orderLineId: "l1" })] }).fixes).toMatchObject([{ unit: "PKT" }]);
    expect(plan({ lines: [line({ unit: "KG" })], invoiceLines: [inv({ orderLineId: "l1", quantity: "50" })] }).fixes).toEqual([]);
  });

  it("changes the product only on one certain pair", () => {
    const wrong = line({ code: "0668", unit: "BOX" });
    expect(plan({ lines: [wrong], invoiceLines: [inv({})] }).fixes).toMatchObject([{ relinkFrom: "0668", code: "0618", unit: "PKT", invoiceLineId: "i1" }]);
    const none = (p: Partial<FixOrder>) => expect(plan(p).fixes).toEqual([]);
    none({ lines: [wrong], invoiceLines: [inv({}), inv({ id: "i2" })] }); // two possibilities
    none({ lines: [wrong, line({ id: "l2", lineNumber: 2, code: null })], invoiceLines: [inv({})] });
    none({ lines: [wrong], invoiceLines: [inv({ quantity: "70" })] });
    none({ lines: [wrong], invoiceLines: [inv({ description: "Pears Packman 1.5Kg Pkt" })] });
    none({ lines: [wrong], invoiceLines: [inv({ description: "Apples Fuji 1Kg" })] }); // another size
    none({ lines: [wrong], invoiceLines: [inv({})], locked: true });
  });

  it("leaves a dispatched order without an invoice alone", () => {
    expect(plan({ dispatched: true, locked: true })).toEqual({ fixes: [], kept: 0, ask: [] });
  });
});
