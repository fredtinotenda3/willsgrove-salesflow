import { describe, expect, it } from "vitest";
import { familyCosts, familyOf, matchQuery, parseInvoiceGrid } from "@/lib/pricing/invoice-cost-core";

const grid = (rows: unknown[][]) => rows;
const inv = (date: string, lines: [string, number, number, number][]) =>
  parseInvoiceGrid(grid([[new Date(`${date}T00:00:00Z`), null, "INV NO. ", 6303, null, "HRE 117"], [], ["ITEM", null, "NO. PER PALLET", "PALLET", "UNITS", "RETAIL", "COSTING++", "TOTAL ++"], ...lines.map(([i, u, r, c]) => [i, null, 64, 1, u, r, c, u * c]), [null, null, null, 30, 99, null, null, 1], [null, null, null, null, "TOTAL IN USD", null, null, 2]]));

describe("parseInvoiceGrid", () => {
  it("reads date, reference and lines, and skips the totals rows", () => {
    const i = inv("2026-11-20", [["FUJI T12D 150 DIE ERF", 192, 17.67, 20.3205]]);
    expect(i.date).toBe("2026-11-20");
    expect(i.reference).toBe("HRE 117");
    expect(i.lines).toHaveLength(1);
    expect(i.lines[0]).toMatchObject({ item: "FUJI T12D 150 DIE ERF", units: 192, costing: 20.3205 });
  });
  it("leaves out rows with a missing or zero figure and says so", () => {
    const i = inv("2026-11-20", [["A*6", 0, 1, 1], ["B*6", 5, 2, 3]]);
    expect(i.lines.map((l) => l.item)).toEqual(["B*6"]);
    expect(i.problems).toHaveLength(1);
  });
  it("reports a file with no header row", () => {
    expect(parseInvoiceGrid([["x"]]).problems[0]).toMatch(/No header/);
  });
});

describe("familyOf: pack sizes are only read when the name states them", () => {
  it("never invents a weight for coded cartons", () => {
    expect(familyOf("C/PINK M18T 110 KINGTREE")).toMatchObject({ family: "C/PINK", carton: true, pack: null });
  });
  it("reads N*1KG, NKG and *N", () => {
    expect(familyOf("CARROTS RUGANI 10*1KG").pack).toMatchObject({ qty: 10, unit: "KG" });
    expect(familyOf("DATES 10KG").pack).toMatchObject({ qty: 10, unit: "KG" });
    expect(familyOf("SWEET MELONS*6")).toMatchObject({ family: "SWEET MELONS", pack: { qty: 6, unit: "EA" } });
  });
  it("leaves an unstated pack empty", () => {
    expect(familyOf("CHERRIES").pack).toBeNull();
    expect(familyOf("CRUSHED GARLIC 150G").pack).toBeNull();
  });
});

describe("familyCosts", () => {
  const a = inv("2026-11-20", [["SWEET MELONS*6", 20, 14, 16]]);
  const b = inv("2026-12-04", [["SWEET MELONS*6", 10, 10, 12], ["FUJI T12D 150 X", 100, 10, 11], ["FUJI T12D 165 X", 100, 10, 13]]);
  it("takes the newest invoice and weights its sizes by cartons", () => {
    const f = familyCosts([a, b], "costing");
    const melons = f.find((x) => x.family === "SWEET MELONS")!;
    expect(melons.cartonCost).toBe("12.0000");
    expect(melons.unitCost).toBe("2.0000");
    expect(melons.earlier).toEqual(["16.0000"]);
    expect(f.find((x) => x.family === "FUJI")).toMatchObject({ cartonCost: "12.0000", unitCost: null, unit: null });
  });
  it("can use the retail column instead", () => {
    expect(familyCosts([a], "retail")[0].cartonCost).toBe("14.0000");
  });
});

describe("matchQuery", () => {
  it("spells out apples written in short form", () => {
    expect(matchQuery("G/DEL")).toBe("APPLE G/DEL");
    expect(matchQuery("PEARS FORELLE")).toBe("PEARS FORELLE");
  });
});
