import { describe, expect, it } from "vitest";
import { aggregateShortfall, type ShortfallLine } from "@/lib/reporting/supply-shortfall-core";
import { priceAndUnitBlockers } from "@/lib/invoice-first/core";

const line = (over: Partial<ShortfallLine> = {}): ShortfallLine => ({
  compared: true,
  sapItemCode: "APL",
  productId: "p1",
  description: "Apples",
  unit: "KG",
  currency: "USD",
  quantity: 20,
  unitPrice: 2,
  invoiceLines: [{ quantity: 10, unit: "kg", value: 20, currency: "USD" }],
  shortages: [{ quantity: 10, unitPrice: null }],
  ...over,
});

describe("ordered, supplied and short by product", () => {
  it("keeps quantity and sales together: 20 ordered, 10 supplied, 10 lost at the unit price", () => {
    const { rows, totals } = aggregateShortfall([line()]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ orderedQty: 20, orderedValue: 40, suppliedQty: 10, suppliedValue: 20, shortQty: 10, lostValue: 20, awaitingQty: 0, otherQty: 0, priceMin: 2, priceMax: 2 });
    expect(totals).toEqual([{ currency: "USD", orderedValue: 40, suppliedValue: 20, lostValue: 20 }]);
  });

  it("never adds different currencies or units together", () => {
    const { rows, totals } = aggregateShortfall([line(), line({ currency: "ZWG" }), line({ unit: "BOX", invoiceLines: [], shortages: [] })]);
    expect(rows).toHaveLength(3);
    expect(totals.map((t) => t.currency).sort()).toEqual(["USD", "ZWG"]);
  });

  it("does not call an uncompared quantity lost", () => {
    const [row] = aggregateShortfall([line({ compared: false, invoiceLines: [], shortages: [] })]).rows;
    expect(row).toMatchObject({ shortQty: 0, lostValue: 0, awaitingQty: 20, otherQty: 0 });
  });

  it("reports a compared gap with no recorded shortage as what it is", () => {
    const [row] = aggregateShortfall([line({ shortages: [] })]).rows;
    expect(row).toMatchObject({ otherQty: 10, shortQty: 0, awaitingQty: 0 });
  });

  it("does not value an unpriced line at zero, or subtract another unit", () => {
    const [unpriced] = aggregateShortfall([line({ unitPrice: null })]).rows;
    expect(unpriced).toMatchObject({ unpricedQty: 20, orderedValue: 0, lostValue: 0, priceMin: null });
    expect(unpriced!.notes).toContain("Some short quantity has no price");

    const [other] = aggregateShortfall([line({ invoiceLines: [{ quantity: 1, unit: "BOX", value: 20, currency: "USD" }], shortages: [] })]).rows;
    expect(other).toMatchObject({ suppliedQty: 0, suppliedValue: 20, otherQty: 0 });
    expect(other!.notes[0]).toContain("BOX");
  });

  it("puts the biggest loss first", () => {
    const { rows } = aggregateShortfall([line({ sapItemCode: "BAN", shortages: [{ quantity: 1, unitPrice: 1 }] }), line()]);
    expect(rows.map((r) => r.sapItemCode)).toEqual(["APL", "BAN"]);
  });
});

describe("nothing is sent or printed without price, unit and quantity", () => {
  it("names every offending line", () => {
    expect(
      priceAndUnitBlockers([
        { lineNumber: 1, unit: "KG", quantity: "5", unitPrice: "2" },
        { lineNumber: 2, unit: null, quantity: "0", unitPrice: null },
        { lineNumber: 3, unit: "KG", quantity: "1", unitPrice: "0" },
      ])
    ).toEqual(["Enter the unit price on lines #2, #3.", "Enter the unit on line #2.", "Enter a quantity above zero on line #2."]);
  });

  it("passes a complete order", () => {
    expect(priceAndUnitBlockers([{ lineNumber: 1, unit: "KG", quantity: "5", unitPrice: "2" }])).toEqual([]);
  });
});
