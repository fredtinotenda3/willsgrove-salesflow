import { describe, expect, it } from "vitest";
import { checkReasonInput, compareLine, scaled, unscaled, type LineInput } from "@/lib/invoice-differences/core";

const base: LineInput = { orderLineId: "l1", lineNumber: 1, description: "Bananas", sapItemCode: "0100", unit: "KG", ordered: "15", picked: "10", invoiced: "10", invoiceUnits: ["KG"], latest: null };

describe("M51 ordered vs picked vs invoiced", () => {
  it("the brief's example: picking shortages stay picking shortages, invoicing gaps are separate", () => {
    const apples = compareLine({ ...base, description: "Apples", ordered: "20", picked: "20", invoiced: "20" }, true);
    const bananas = compareLine(base, true);
    const oranges = compareLine({ ...base, description: "Oranges", ordered: "10", picked: "0", invoiced: "0", invoiceUnits: [] }, true);
    const potatoes = compareLine({ ...base, description: "Potatoes", ordered: "25", picked: "25", invoiced: "20" }, true);
    expect([apples.status, apples.pickingGap, apples.invoiceGap]).toEqual(["FULLY_INVOICED", "0", "0"]);
    // 5 kg short at picking, all 10 picked were invoiced: nothing to explain at invoicing.
    expect([bananas.status, bananas.pickingGap, bananas.invoiceGap]).toEqual(["FULLY_INVOICED", "5", "0"]);
    expect([oranges.status, oranges.pickingGap]).toEqual(["NOTHING_PICKED", "10"]);
    // 25 picked, 20 invoiced: an invoicing difference with no reason -- unexplained, never "out of stock".
    expect([potatoes.status, potatoes.invoiceGap]).toEqual(["UNEXPLAINED", "5"]);
  });

  it("uses only factual labels before anything is invoiced", () => {
    expect(compareLine({ ...base, picked: null, invoiced: "0", invoiceUnits: [] }, false).status).toBe("NOT_PICKED");
    expect(compareLine({ ...base, invoiced: "0", invoiceUnits: [] }, false).status).toBe("AWAITING_INVOICE");
    // Once the order has an invoice, a line left off it is unexplained until someone says why.
    expect(compareLine({ ...base, invoiced: "0", invoiceUnits: [] }, true).status).toBe("UNEXPLAINED");
  });

  it("flags over-invoicing and lines invoiced in another unit", () => {
    expect(compareLine({ ...base, invoiced: "12" }, true)).toMatchObject({ status: "OVER_INVOICED", invoiceGap: "-2" });
    expect(compareLine({ ...base, invoiceUnits: ["BOX"] }, true).status).toBe("UNIT_DIFFERS");
    expect(compareLine({ ...base, invoiceUnits: ["kg "] }, true).status).toBe("FULLY_INVOICED");
  });

  it("a reason explains the quantities it was given for, and asks again when they change", () => {
    const latest = { reason: "CUSTOMER_REDUCED_AT_INVOICING" as const, note: null, byName: "A", at: "2026-12-24T08:00:00Z", pickedQuantity: "25", invoicedQuantity: "20" };
    const line = { ...base, ordered: "25", picked: "25", invoiced: "20", latest };
    expect(compareLine(line, true).status).toBe("EXPLAINED");
    expect(compareLine({ ...line, invoiced: "22" }, true).status).toBe("REASON_OUTDATED");
    expect(compareLine({ ...line, picked: "24" }, true).status).toBe("REASON_OUTDATED");
    // A matching line needs no reason, whatever was recorded before.
    expect(compareLine({ ...line, invoiced: "25" }, true).status).toBe("FULLY_INVOICED");
  });

  it("validates reasons", () => {
    expect(checkReasonInput("CUSTOMER_CANCELLED", null, "UNEXPLAINED")).toEqual({ ok: true, note: null });
    expect(checkReasonInput("OTHER", "  ", "UNEXPLAINED")).toMatchObject({ ok: false });
    expect(checkReasonInput("OTHER", "Sent with the next truck", "UNEXPLAINED")).toEqual({ ok: true, note: "Sent with the next truck" });
    expect(checkReasonInput("OUT_OF_STOCK", null, "UNEXPLAINED")).toMatchObject({ ok: false });
    expect(checkReasonInput("CUSTOMER_CANCELLED", null, "FULLY_INVOICED")).toMatchObject({ ok: false });
    expect(checkReasonInput("CUSTOMER_CANCELLED", null, "UNIT_DIFFERS")).toMatchObject({ ok: false });
  });

  it("exact decimals", () => {
    expect(unscaled(scaled("0.1") + scaled("0.2"))).toBe("0.3");
    expect(unscaled(scaled("10.0000") - scaled("12.5"))).toBe("-2.5");
  });
});
