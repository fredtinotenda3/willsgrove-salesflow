import { describe, expect, it } from "vitest";
import { additionPo, matchesPo, poDigits, poKey, samePo } from "@/lib/invoice-documents/reference";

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
  it("M84: words after the number do not hide it, another number does", () => {
    expect(matchesPo("115819 ADDITION", "115819")).toBe(true);
    expect(matchesPo("PO 115819 (extra)", "order no 115819")).toBe(true);
    expect(matchesPo("107687-2", "107687")).toBe(false);
    expect(matchesPo("115819 ADDITION", "115797")).toBe(false);
    expect(matchesPo("ALLOCATION", "ALLOCATION")).toBe(false);
    expect(samePo("115819 ADDITION", "115819")).toBe(false); // an addition is its own order, not a duplicate
  });
  it("M85: a follow-up order is an addition to the PO", () => {
    expect(additionPo("107687")).toBe("107687 ADDITION");
    expect(additionPo("107687 ADDITION")).toBe("107687 ADDITION 2");
    expect(additionPo("107687 ADDITION 2")).toBe("107687 ADDITION 3");
    expect(additionPo("ALLOCATION")).toBe("ALLOCATION");
    for (const v of ["107687 ADDITION", "107687 ADDITION 2"]) { expect(matchesPo(v, "107687")).toBe(true); expect(samePo(v, "107687")).toBe(false); }
  });
  it("searches by the longest run of digits", () => {
    expect(poDigits("AB12-204918")).toBe("204918");
  });
});
