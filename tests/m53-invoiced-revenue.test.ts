import { describe, it, expect } from "vitest";
import { computeMoney } from "@/lib/invoice-documents/checks";
import { HRE666661 } from "./fixtures/sap-invoice-hre666661";
import {
  IS_LOST_SALE,
  bucketLost,
  categoryForInvoicingReason,
  chooseLostPrice,
  classifyInvoice,
  comparePrice,
  grossProfit,
  type InvoiceForBasis,
} from "@/lib/invoiced-revenue/core";
import { invoicedLinesCsv } from "@/lib/invoiced-revenue/export";
import type { ExportLine } from "@/lib/invoiced-revenue/report";

const csvInvoice = (over: Partial<InvoiceForBasis> = {}): InvoiceForBasis => ({
  source: "CSV_IMPORT",
  subtotal: "100.00",
  taxTotal: "15.00",
  total: "115.00",
  lines: [
    { lineTotal: "60.00", netAmount: null },
    { lineTotal: "40.00", netAmount: null },
  ],
  ...over,
});

describe("M53 invoice basis: revenue only where SAP's own figures prove the net", () => {
  it("a verified upload (the real invoice HRE666661) is actual revenue: total minus VAT, net lines", () => {
    const money = computeMoney(HRE666661);
    const b = classifyInvoice({
      source: "DOCUMENT_UPLOAD",
      subtotal: HRE666661.subTotal,
      taxTotal: HRE666661.vatTotal,
      total: HRE666661.total,
      lines: money.lines.map((l) => ({ lineTotal: l!.net, netAmount: l!.net })),
    });
    expect(b).toMatchObject({ basis: "ACTUAL", net: "1631.88", vat: "2.82", gross: "1634.70", lineNetKnown: true });
  });

  it("a SAP import whose lines add up to the pre-VAT sub total: actual, line values are net", () => {
    expect(classifyInvoice(csvInvoice())).toMatchObject({ basis: "ACTUAL", net: "100.00", vat: "15.00", gross: "115.00", lineNetKnown: true });
  });

  it("a SAP import whose lines include VAT: the invoice net is known, its lines are not used per product", () => {
    const b = classifyInvoice(csvInvoice({ lines: [{ lineTotal: "69.00", netAmount: null }, { lineTotal: "46.00", netAmount: null }] }));
    expect(b).toMatchObject({ basis: "ACTUAL", net: "100.00", lineNetKnown: false });
    expect(b.reason).toContain("not used per product");
  });

  it("a document discount: net is total minus VAT (after the discount); lines summing to the pre-discount sub total are still net", () => {
    const b = classifyInvoice(csvInvoice({ subtotal: "100.00", taxTotal: "13.50", total: "103.50" }));
    expect(b).toMatchObject({ basis: "ACTUAL", net: "90.00", lineNetKnown: true });
  });

  it("an import without a VAT figure is not revenue unless sub total, total and lines all agree (zero VAT shown, not assumed)", () => {
    expect(classifyInvoice(csvInvoice({ taxTotal: null, subtotal: null, total: "115.00" }))).toMatchObject({ basis: "UNCONFIRMED", net: null, storedValue: "100.00" });
    expect(classifyInvoice(csvInvoice({ taxTotal: null, subtotal: "100.00", total: "100.00" }))).toMatchObject({ basis: "ACTUAL", net: "100.00", vat: "0.00" });
    expect(classifyInvoice(csvInvoice({ taxTotal: null, subtotal: "100.00", total: "115.00" }))).toMatchObject({ basis: "UNCONFIRMED" });
  });

  it("an invoice typed into SalesFlow is never revenue, whatever its numbers", () => {
    expect(classifyInvoice(csvInvoice({ source: "SALESFLOW_RECORD" }))).toMatchObject({ basis: "RECORDED", net: null, lineNetKnown: false, storedValue: "100.00" });
  });

  it("lines without values cannot confirm anything per line", () => {
    expect(classifyInvoice(csvInvoice({ lines: [{ lineTotal: "60.00", netAmount: null }, { lineTotal: null, netAmount: null }] }))).toMatchObject({ basis: "ACTUAL", lineNetKnown: false });
  });
});

describe("M53 prices invoiced against the order", () => {
  const ol = { unit: "KG", currency: "USD", unitPrice: "2.00" };
  it("finds lines invoiced below or above the order, in value", () => {
    expect(comparePrice({ invoicedQuantity: "10", invoicedNet: "18.00", invoiceUnit: "kg", invoiceCurrency: "usd", orderLine: ol })).toEqual({ compared: true, invoicedUnitPrice: "1.8000", orderUnitPrice: "2.0000", perUnit: "-0.2000", value: "-2.00", direction: "BELOW" });
    expect(comparePrice({ invoicedQuantity: "10", invoicedNet: "21.00", invoiceUnit: "KG", invoiceCurrency: "USD", orderLine: ol })).toMatchObject({ direction: "ABOVE", value: "1.00" });
  });
  it("treats a rounded unit price as the same price", () => {
    expect(comparePrice({ invoicedQuantity: "3", invoicedNet: "6.01", invoiceUnit: "KG", invoiceCurrency: "USD", orderLine: ol })).toMatchObject({ direction: "SAME", value: "0.00" });
  });
  it("never compares across units or currencies, or without an order price", () => {
    expect(comparePrice({ invoicedQuantity: "1", invoicedNet: "2", invoiceUnit: "EA", invoiceCurrency: "USD", orderLine: ol })).toEqual({ compared: false, why: "UNIT_DIFFERS" });
    expect(comparePrice({ invoicedQuantity: "1", invoicedNet: "2", invoiceUnit: "KG", invoiceCurrency: "ZWG", orderLine: ol })).toEqual({ compared: false, why: "CURRENCY_DIFFERS" });
    expect(comparePrice({ invoicedQuantity: "1", invoicedNet: "2", invoiceUnit: "KG", invoiceCurrency: "USD", orderLine: { ...ol, unitPrice: null } })).toEqual({ compared: false, why: "NO_ORDER_PRICE" });
    expect(comparePrice({ invoicedQuantity: "1", invoicedNet: "2", invoiceUnit: "KG", invoiceCurrency: "USD", orderLine: null })).toEqual({ compared: false, why: "NO_ORDER_LINE" });
    expect(comparePrice({ invoicedQuantity: "0", invoicedNet: "0", invoiceUnit: "KG", invoiceCurrency: "USD", orderLine: ol })).toEqual({ compared: false, why: "NO_QUANTITY" });
  });
});

describe("M53 gross profit: a missing cost is never zero", () => {
  it("is complete only when every line is costed", () => {
    expect(grossProfit([{ net: "100", quantity: "10", unitCost: "6" }, { net: "50", quantity: "5", unitCost: "8" }])).toMatchObject({ complete: true, costedLines: 2, revenueCosted: "150.00", cost: "100.00", grossProfit: "50.00", marginPercent: "33.3" });
  });
  it("leaves uncosted revenue out and says so", () => {
    const gp = grossProfit([{ net: "100", quantity: "10", unitCost: "6" }, { net: "50", quantity: "5", unitCost: null }]);
    expect(gp).toMatchObject({ complete: false, lines: 2, costedLines: 1, revenueCosted: "100.00", cost: "60.00", grossProfit: "40.00", revenueUncosted: "50.00" });
  });
  it("has no margin and is not complete with nothing to cost", () => {
    expect(grossProfit([])).toMatchObject({ complete: false, marginPercent: null });
    expect(grossProfit([{ net: "10", quantity: "1", unitCost: null }])).toMatchObject({ complete: false, marginPercent: null, grossProfit: "0.00" });
  });
});

describe("M53 lost-sales categories", () => {
  it("counts only goods that could not be supplied as lost sales", () => {
    expect(Object.entries(IS_LOST_SALE).filter(([, v]) => v).map(([k]) => k)).toEqual(["LOST_AT_PICKING", "LOST_AT_INVOICING"]);
    expect(categoryForInvoicingReason("NOT_AVAILABLE_AT_INVOICING")).toBe("LOST_AT_INVOICING");
    expect(categoryForInvoicingReason("CUSTOMER_REDUCED_AT_INVOICING")).toBe("CUSTOMER_CANCELLED");
    expect(categoryForInvoicingReason("SUBSTITUTED_ON_INVOICE")).toBe("SUBSTITUTED");
    expect(categoryForInvoicingReason("AWAITING_FURTHER_INVOICE")).toBe("AWAITING_FURTHER_INVOICE");
    for (const r of ["OMITTED_FROM_INVOICE", "INVOICING_CORRECTION", "ORDER_ENTRY_ERROR", "OTHER"] as const) expect(categoryForInvoicingReason(r)).toBe("INVOICING_CORRECTION");
  });
  it("values at the invoiced price where one exists, otherwise the order's, never inventing one", () => {
    expect(chooseLostPrice("1.8000", "2")).toEqual({ price: "1.8000", by: "INVOICED_PRICE" });
    expect(chooseLostPrice(null, "2")).toEqual({ price: "2.0000", by: "ORDER_PRICE" });
    expect(chooseLostPrice(null, null)).toEqual({ price: null, by: "UNPRICED" });
  });
  it("buckets per category and currency, skipping zero quantities and keeping currencies apart", () => {
    const buckets = bucketLost([
      { category: "LOST_AT_PICKING", currency: "usd", quantity: "5", invoicedUnitPrice: "1.8000", orderUnitPrice: "2" },
      { category: "LOST_AT_PICKING", currency: "USD", quantity: "2", invoicedUnitPrice: null, orderUnitPrice: "3" },
      { category: "LOST_AT_PICKING", currency: "USD", quantity: "4", invoicedUnitPrice: null, orderUnitPrice: null },
      { category: "LOST_AT_PICKING", currency: "ZWG", quantity: "1", invoicedUnitPrice: null, orderUnitPrice: "40" },
      { category: "CUSTOMER_CANCELLED", currency: "USD", quantity: "0", invoicedUnitPrice: null, orderUnitPrice: "2" },
    ]);
    expect(buckets).toEqual([
      { category: "LOST_AT_PICKING", currency: "USD", lines: 3, value: "15.00", unpricedLines: 1, atInvoicedPrice: 1, atOrderPrice: 1 },
      { category: "LOST_AT_PICKING", currency: "ZWG", lines: 1, value: "40.00", unpricedLines: 0, atInvoicedPrice: 0, atOrderPrice: 1 },
    ]);
  });
});

describe("M53 export", () => {
  const line: ExportLine = {
    sapDocNum: "HRE1", invoiceDate: "2026-12-23", source: "DOCUMENT_UPLOAD", customer: "=HYPERLINK(\"x\")", currency: "USD", code: "0001", description: "Bananas", quantity: "10", unit: "KG",
    net: "18.00", orderReference: "SO-1", orderUnitPrice: "2.0000", invoicedUnitPrice: "1.8000", differencePerUnit: "-0.2000", difference: "-2.00", priceCheck: "below order price",
    unitCost: "1.2000", cost: "12.00", grossProfit: "6.00",
  };
  it("writes numbers as numbers (negatives stay numeric) and neutralises formulas", () => {
    const csv = invoicedLinesCsv([line], false);
    const [header, row] = csv.split("\r\n");
    expect(header).not.toContain("buying cost");
    expect(row).toContain(",-2.00,");
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    expect(row).not.toContain("1.2000");
  });
  it("adds the cost columns only when asked to by a caller allowed to see costs", () => {
    const csv = invoicedLinesCsv([line], true);
    expect(csv.split("\r\n")[0]).toContain('"unit buying cost","buying cost","gross profit"');
    expect(csv).toContain(",1.2000,12.00,6.00");
    expect(invoicedLinesCsv([{ ...line, unitCost: null, cost: null, grossProfit: null }], true)).toContain('"not costed"');
  });
});
