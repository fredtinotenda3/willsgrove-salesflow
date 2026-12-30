import { describe, expect, it } from "vitest";
import { poDigits, poKey, samePo } from "@/lib/invoice-documents/reference";

describe("M82 the PO number ties an order to its SAP invoice", () => {
  it("reads the references printed on real invoices", () => {
    expect(poKey("221221")).toBe("221221");
    expect(poKey("order no 268947")).toBe("268947");
    expect(poKey("PO 2569467")).toBe("2569467");
    expect(poKey("PO-107687")).toBe("107687");
  });
  it("words without a number are not a PO: they are printed on many invoices", () => {
    for (const v of ["ALLOCATION", "KADOMA", "TIGER RESORT", "", "  ", null, undefined]) expect(poKey(v)).toBeNull();
    expect(samePo("ALLOCATION", "ALLOCATION")).toBe(false);
  });
  it("part of a number is not the number", () => {
    expect(samePo("10768", "107687")).toBe(false);
    expect(samePo("PO 107687", "107687")).toBe(true);
    expect(samePo("107687-2", "107687")).toBe(false);
  });
  it("searches by the longest run of digits", () => {
    expect(poDigits("AB12-204918")).toBe("204918");
  });
});
