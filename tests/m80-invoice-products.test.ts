import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL, buildCatalogue, parseCatalogue, type InvoiceEvidence } from "@/lib/sap-catalogue/core";

const line = (over: Partial<InvoiceEvidence>): InvoiceEvidence => ({ invoice: "HRE1", date: "2026-12-28", customerCode: "C1", customerName: "Hotel Zig", currency: "ZWG", code: "0467", description: "Bananas Medium Lse Kg", unit: "KG", quantity: "20", unitPrice: "23.80", discount: "0", vat: "0", gross: "476", ...over });

describe("M80 products from every invoice", () => {
  it("a ZWG invoice adds the product but never a USD price", () => {
    const c = buildCatalogue([line({})]);
    expect(c.products.map((p) => p.code)).toEqual(["0467"]);
    expect(c.prices).toEqual([]);
  });
  it("a ZWG invoice does not replace a USD price", () => {
    const c = buildCatalogue([line({ invoice: "HRE2", date: "2026-12-29" }), line({ customerName: "TM Kariba", currency: "USD", unitPrice: "0.90", gross: "18" })]);
    expect(c.prices).toMatchObject([{ priceFor: ALL, price: "0.9000" }]);
  });
  it("the files hold every product of the 42 invoices, each with a unit", () => {
    const c = parseCatalogue(readFileSync("data/sap-catalogue/products.csv", "utf8"), readFileSync("data/sap-catalogue/selling-prices.csv", "utf8"));
    expect(c.products.length).toBeGreaterThanOrEqual(114);
    expect(c.products.filter((p) => !p.unit || !p.group)).toEqual([]);
    // Invoice HRE679401, lines 1 to 10.
    const codes = new Set(c.products.map((p) => p.code));
    for (const code of ["0239", "0241", "0150", "0149", "0154", "0546", "0170", "0723", "0724", "0571"]) expect(codes.has(code)).toBe(true);
  });
});
