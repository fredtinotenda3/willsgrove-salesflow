import { describe, expect, it } from "vitest";
import { checkInvoiceAgainstOrder, type InvoiceInput } from "@/lib/contribution/invoices";
import { checkWrittenOff, dispositionState, recordDispositionSchema } from "@/lib/contribution/disposition";
import { buildCostTemplateCsv, classifyCoverage } from "@/lib/costs/coverage";

const inv = (over: Partial<InvoiceInput> = {}): InvoiceInput => ({ invoiceId: "i1", number: "INV-1", currency: "USD", total: "200.00", lines: [{ matchedOrderId: "o1", quantityInvoiced: "100", orderUnitPrice: "2.00" }], ...over });

describe("checkInvoiceAgainstOrder", () => {
  it("MATCHES when the invoice equals the order (no VAT adjustment)", () => {
    expect(checkInvoiceAgainstOrder(inv()).status).toBe("MATCHES");
  });
  it("tolerates cent rounding per line only", () => {
    expect(checkInvoiceAgainstOrder(inv({ total: "200.004" })).status).toBe("MATCHES");
    expect(checkInvoiceAgainstOrder(inv({ total: "200.02" })).status).toBe("DIFFERS");
  });
  it("DIFFERS when a VAT-inclusive total is on the invoice without a VAT figure, and says by how much", () => {
    const c = checkInvoiceAgainstOrder(inv({ total: "230.00" }));
    expect(c.status).toBe("DIFFERS");
    expect(c.difference).toBe("30.00");
    expect(c.note).toMatch(/above/);
  });
  it("cannot check when unmatched, several orders, no price or no lines", () => {
    expect(checkInvoiceAgainstOrder(inv({ lines: [{ matchedOrderId: null, quantityInvoiced: "1", orderUnitPrice: "2" }] })).status).toBe("CANNOT_CHECK");
    expect(checkInvoiceAgainstOrder(inv({ lines: [{ matchedOrderId: "o1", quantityInvoiced: "1", orderUnitPrice: "2" }, { matchedOrderId: "o2", quantityInvoiced: "1", orderUnitPrice: "2" }] })).status).toBe("CANNOT_CHECK");
    expect(checkInvoiceAgainstOrder(inv({ lines: [{ matchedOrderId: "o1", quantityInvoiced: "1", orderUnitPrice: null }] })).status).toBe("CANNOT_CHECK");
    expect(checkInvoiceAgainstOrder(inv({ lines: [] })).status).toBe("CANNOT_CHECK");
  });
  it("M53: compares the net (total minus the VAT SAP records) with the ex-VAT order amount", () => {
    // Order 100 x 2.00 = 200.00 excluding VAT; the fiscal invoice adds 15% VAT = 230.00.
    expect(checkInvoiceAgainstOrder(inv({ total: "230.00", vat: "30.00" }))).toMatchObject({ status: "MATCHES", invoiceTotal: "200.00", difference: "0.00" });
    const off = checkInvoiceAgainstOrder(inv({ total: "231.15", vat: "30.15" }));
    expect(off).toMatchObject({ status: "DIFFERS", invoiceTotal: "201.00", difference: "1.00" });
    expect(off.note).toContain("net of VAT");
  });
  it("NO_TOTAL when the header total is not recorded", () => {
    expect(checkInvoiceAgainstOrder(inv({ total: null })).status).toBe("NO_TOTAL");
  });
});

describe("rejected goods disposition", () => {
  it("accepts 0 up to the rejected quantity, no more", () => {
    expect(checkWrittenOff("10", "0").ok).toBe(true);
    expect(checkWrittenOff("10", "10").ok).toBe(true);
    expect(checkWrittenOff("10", "2.5").ok).toBe(true);
    expect(checkWrittenOff("10", "10.0001").ok).toBe(false);
  });
  it("rejects non-numbers, negatives and lines with nothing rejected", () => {
    expect(checkWrittenOff("10", "-1").ok).toBe(false);
    expect(checkWrittenOff("10", "abc").ok).toBe(false);
    expect(checkWrittenOff("10", "1e3").ok).toBe(false);
    expect(checkWrittenOff("0", "0").ok).toBe(false);
  });
  it("states: not recorded, restocked, part, all", () => {
    expect(dispositionState({ rejectedQuantity: "0", recorded: false, writtenOffQuantity: null })).toBe("NOT_REQUIRED");
    expect(dispositionState({ rejectedQuantity: "10", recorded: false, writtenOffQuantity: null })).toBe("NOT_RECORDED");
    expect(dispositionState({ rejectedQuantity: "10", recorded: true, writtenOffQuantity: "0" })).toBe("ALL_RESTOCKED");
    expect(dispositionState({ rejectedQuantity: "10", recorded: true, writtenOffQuantity: "4" })).toBe("PART_WRITTEN_OFF");
    expect(dispositionState({ rejectedQuantity: "10", recorded: true, writtenOffQuantity: "10" })).toBe("ALL_WRITTEN_OFF");
  });
  it("the request schema needs at least one line and a numeric quantity", () => {
    expect(recordDispositionSchema.safeParse({ lines: [] }).success).toBe(false);
    expect(recordDispositionSchema.safeParse({ lines: [{ deliveryLineId: "d1", writtenOffQuantity: "x" }] }).success).toBe(false);
    expect(recordDispositionSchema.safeParse({ lines: [{ deliveryLineId: "d1", writtenOffQuantity: "2" }], note: "bruised" }).success).toBe(true);
  });
});

describe("cost coverage", () => {
  const sold = [
    { productId: "a", itemCode: "A1", name: "Tomatoes", unit: "KG", lines: 5 },
    { productId: "b", itemCode: "B1", name: "Kale", unit: "BNCH", lines: 9 },
    { productId: "c", itemCode: "C1", name: "Onions", unit: "KG", lines: 2 },
    { productId: "d", itemCode: null, name: "No code", unit: "EA", lines: 1 },
  ];
  const cost = (productId: string, unitOfMeasure: string, effectiveFrom: string) => ({ productId, currency: "USD", unitCost: "1.00", unitOfMeasure, effectiveFrom, enteredAt: `${effectiveFrom}T00:00:00Z` });
  const cov = classifyCoverage(sold, [cost("a", "KG", "2026-12-01"), cost("c", "BOX", "2026-12-02"), cost("a", "KG", "2027-01-01")], "2026-12-10");

  it("classifies costed, unit-differs and no-cost, gaps first", () => {
    expect(cov.costed).toBe(1);
    expect(cov.unitDiffers).toBe(1);
    expect(cov.noCost).toBe(2);
    expect(cov.rows[0].status).toBe("NO_COST");
    expect(cov.rows[cov.rows.length - 1].status).toBe("COSTED");
  });
  it("uses the cost in force on the date, not one dated later", () => {
    const a = cov.rows.find((r) => r.productId === "a")!;
    expect(a.costDate).toBe("2026-12-01");
    expect(a.costAgeDays).toBe(9);
  });
  it("the template lists gaps with item code and selling unit, empty Unit Cost, and skips rows without an item code", () => {
    const csv = buildCostTemplateCsv(cov.rows, "2026-12-10");
    const rows = csv.trim().split("\r\n");
    expect(rows[0]).toBe("Item Code,Item Name,UoM,Unit Cost,Currency,Effective From,Note");
    expect(rows).toHaveLength(3); // header + Kale + Onions (Tomatoes is costed, "No code" has no item code)
    expect(csv).toContain("B1,Kale,BNCH,,USD,2026-12-10");
    expect(csv).toContain("C1,Onions,KG,,USD,2026-12-10,Existing cost is per BOX; this product is sold per KG");
    expect(csv).not.toContain("Tomatoes");
    expect(csv).not.toContain("No code");
  });
});

describe("cost template is safe to open in a spreadsheet", () => {
  it("neutralises formula-looking names", () => {
    const csv = buildCostTemplateCsv([{ productId: "x", itemCode: "X1", name: "=HYPERLINK(\"http://evil\")", unit: "KG", lines: 1, status: "NO_COST", costUnit: null, unitCost: null, costDate: null, costAgeDays: null }], "2026-12-10");
    const dataRow = csv.trim().split("\r\n")[1];
    expect(dataRow).not.toMatch(/^"?=/);
    expect(dataRow.split(",")[1]).not.toMatch(/^"?=/);
  });
});
