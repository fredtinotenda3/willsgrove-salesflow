import { describe, expect, it } from "vitest";
import { buildInsight, type InsightOrderInput, type InsightLineInput } from "@/lib/insights/core";
import { producePicture } from "@/lib/insights/produce";
import { parseInsightFilters } from "@/lib/insights/filters";
import { parseSapInvoicePages } from "@/lib/invoice-documents/sap-text";
import { normRef } from "@/lib/invoice-documents/reference";

const line = (over: Partial<InsightLineInput>): InsightLineInput => ({ product: "Apples", unit: "KG", ordered: "10", orderPrice: "2", invoiced: "10", invoicedValue: "20", invoiceUnits: ["KG"], reason: null, ...over });
const order = (lines: InsightLineInput[], extras: InsightOrderInput["extras"] = []): InsightOrderInput => ({
  orderId: "o1", reference: "ORD-1", customerName: "Shop", customerPoReference: "1", currency: "USD", invoiceDate: "2026-12-22", invoiceNumbers: ["1"], compared: false, stage: "NO_TRIP", trip: null, lines, extras,
});

describe("M59 order vs invoice engine", () => {
  const data = buildInsight([
    order(
      [
        line({}),
        line({ product: "Bananas", invoiced: "6", invoicedValue: "12" }),
        line({ product: "Onions", invoiced: "0", invoicedValue: "0", invoiceUnits: [] }),
        line({ product: "Mango", invoiced: "12", invoicedValue: "24" }),
        line({ product: "Carrots", invoicedValue: "25" }),
        line({ product: "Melon", invoiceUnits: ["EA"], invoiced: "4", invoicedValue: "18" }),
        line({ product: "Kiwi", orderPrice: null, invoicedValue: "7" }),
      ],
      [{ product: "Lemons", unit: "KG", quantity: "3", value: "9" }]
    ),
  ]);
  const s = data.summary;

  it("closes the bridge from order value to invoice value to the cent", () => {
    const total = s.bridge.reduce((sum, step) => sum + Number(step.amount), Number(s.orderValue));
    expect(total.toFixed(2)).toBe(s.invoiceValue);
    expect(s.orderValue).toBe("120.00");
    expect(s.invoiceValue).toBe("115.00");
  });

  it("names the products and quantities behind each step", () => {
    const short = s.bridge.find((b) => b.key === "short")!;
    expect(short.items.map((i) => [i.product, i.quantity, i.amount])).toEqual([["Onions", "-10", "-20.00"], ["Bananas", "-4", "-8.00"]]);
    expect(s.bridge.map((b) => b.key)).toEqual(["short", "excess", "price", "additional", "unit", "noPrice"]);
  });

  it("labels each line and never compares different units", () => {
    expect(data.orders[0]!.rows.map((r) => r.status)).toEqual(["MATCHED", "SHORT", "NOT_INVOICED", "EXCESS", "PRICE", "UNIT", "NO_PRICE", "ADDITIONAL"]);
    expect(data.orders[0]!.rows[5]!.variance).toBeNull();
    expect(s.exceptions).toBe(7);
  });

  it("does not call a cent of SAP price rounding a price change", () => {
    const one = buildInsight([order([line({ ordered: "7", invoiced: "7", orderPrice: "1.333", invoicedValue: "9.33" })])]);
    expect(one.orders[0]!.rows[0]!.status).toBe("MATCHED");
  });

  it("is empty, not broken, with nothing invoiced", () => {
    const none = buildInsight([]);
    expect(none.summary.fulfilmentPercent).toBeNull();
    expect(none.summary.variancePercent).toBeNull();
  });
});

describe("M59 pictures and filters", () => {
  it("picks the more specific picture first", () => {
    expect(producePicture("Sweet Potatoes 1kg")).toBe("/produce/sweet-potato.webp");
    expect(producePicture("Pineapples")).toBe("/produce/pineapple.webp");
    expect(producePicture("Apples G/Smith")).toBe("/produce/green-apple.webp");
    expect(producePicture("Iceberg Lettuce")).toBe("/produce/greens.webp");
    expect(producePicture("Something else")).toBe("/produce/basket.webp");
  });
  it("ignores junk and uses the Harare date", () => {
    const f = parseInsightFilters((k) => ({ from: "x", stage: "DROP", currency: "EUR", customer: "../x" })[k as "from"], new Date("2026-12-25T23:00:00Z"));
    expect(f).toEqual({ from: "2026-11-27", to: "2026-12-26", currency: "USD", customerId: null, stage: "all" });
  });
});

// Synthetic page in the SAP layout: no real customer, bank or contact details.
const page = (number: string, rows: string[], total: string, extra: string[] = []) => [
  "FISCAL TAX INVOICE",
  `Number : ${number}`,
  "Date : 22/12/2026",
  "Reference : order no 5551",
  "Customer Code : C0001",
  "Customer Name : Test Shop",
  "1 Test Road",
  "Line Item Description Quantity Unit Price Discount VAT Total",
  ...rows,
  "Received in Good Order",
  `Sub Total USD ${total}`,
  "Discount USD 0.00",
  "VAT Total USD 0.00",
  `Total USD ${total}`,
  ...extra,
];

describe("M59 SAP text-layer reader", () => {
  it("splits a print run into invoices and joins continuation pages", () => {
    const out = parseSapInvoicePages([
      page("111", ["1 FRU001 Apples Red 10.00 KG 2.00 0.00 0.00 20.00"], "1,030.00"),
      page("111", ["2 VEG002 Onions 1,010.00 KG 1.00 0.00 0.00 1,010.00"], "1,030.00"),
      page("222", ["1 FRU001 Apples Red 1.00 KG 2.00 0.00 0.00 2.00"], "2.00"),
    ])!;
    expect(out.map((i) => [i.reading.invoiceNumber, i.pages, i.reading.lines.length])).toEqual([["111", [0, 1], 2], ["222", [2], 1]]);
    expect(out[0]!.reading).toMatchObject({ currency: "USD", total: "1030.00", customerName: "Test Shop", reference: "order no 5551" });
    expect(out[0]!.reading.lines[1]).toMatchObject({ quantity: "1010.00", description: "Onions" });
  });

  it("reads a row whose unit SAP left blank", () => {
    const [one] = parseSapInvoicePages([page("3", ["1 0292 Pepper Red 300G                         30.00                0.70       0.00        0.00           21.00"], "21.00")])!;
    expect(one!.reading.lines[0]).toMatchObject({ description: "Pepper Red 300G", quantity: "30.00", unit: null, unitPrice: "0.70", lineTotal: "21.00" });
  });

  it("gives up entirely rather than dropping a row or a page", () => {
    expect(parseSapInvoicePages([page("1", ["1 FRU001 Apples ten KG"], "20.00")])).toBeNull();
    expect(parseSapInvoicePages([page("1", ["1 FRU001 Apples 10.00 KG 2.00 0.00 0.00 20.00"], "20.00"), ["A delivery note"]])).toBeNull();
    expect(parseSapInvoicePages([])).toBeNull();
  });
});

describe("M59 PO reference labels", () => {
  it("ignores a written-out label but never eats part of the number", () => {
    for (const v of ["order no 268947", "PO 268947", "P.O. No: 268947", "Purchase Order #268947", "PO268947", "268947"]) expect(normRef(v)).toBe("268947");
    expect(normRef("order no AB-12")).toBe("AB-12");
    expect(normRef("POLAND-1")).toBe("POLAND-1");
    expect(normRef("ORDER")).toBe("ORDER");
  });
});
