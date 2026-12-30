import { describe, expect, it } from "vitest";
import { inOrderUnits, kgPerBox, orderUnitsPerInvoiced } from "@/lib/invoice-differences/order-units";
import { previewOrder, routeFileSchema, type PreviewInvoiceLine, type PreviewOrderLine } from "@/lib/invoice-first/route-batch-core";
import { indexForOrders } from "@/lib/matching/order-match";
import { readFileSync } from "node:fs";

const units = (quantity: string, unit: string | null, description: string, order: string) => { const r = inOrderUnits({ quantity, unit, description }, order); return `${r.quantity} ${r.unit}`; };

describe("an invoice line in the order's unit", () => {
  it("a box of known weight is its kilograms when the order is per kg", () => {
    expect(units("1", "BOX", "Apples Fuji Mk4 18Kg Box", "KG")).toBe("18 KG");
    expect(units("4", "BOX", "Apples C.Pink Mk4 18Kg Box", "KG")).toBe("72 KG");
    expect(units("1", "BOX", "Pears Packham Mk6 12.5Kg Box", "KG")).toBe("12.5 KG");
    // What was charged agrees: 36.00 a box is 2.00 a kg, 27.38 is 2.19.
    expect(36 / Number(orderUnitsPerInvoiced({ unit: "BOX", description: "Apples Fuji Mk4 18Kg Box" }, "KG"))).toBe(2);
    expect((27.38 / 12.5).toFixed(2)).toBe("2.19");
  });
  it("a box ordered by the box stays a box, and a box of unknown weight or a case of packs is never converted", () => {
    expect(units("2", "BOX", "Apples Fuji Mk4 18Kg Box", "BOX")).toBe("2 BOX");
    expect(units("2", "BOX", "Pears Packham Box", "KG")).toBe("2 BOX");
    expect(kgPerBox("Apples Fuji 8 X 1.5Kg Econo Box")).toBeNull();
    expect(kgPerBox("Potatoes 10Kg Poc")).toBeNull();
  });
  it("one pack is one pack whatever it is called; a pack is never a kilogram", () => {
    expect(units("10", "PKT", "Onion 1Kg Net", "NET")).toBe("10 NET");
    expect(units("3", "PNT", "Strawberry Pun 400G", "EA")).toBe("3 EA");
    expect(units("3", "PNT", "Strawberry Pun 400G", "KG")).toBe("3 PNT");
    expect(units("20", "EA", "Orange Per Kg", "KG")).toBe("20 KG");
  });
});

describe("the comparison worked out before anything is written", () => {
  const names = ["Apple Fuji Per Kg", "Apples Fuji Mk4 18Kg Box", "Fine Beans Per Kg", "Fine Beans Lse-Kg", "Apples C/Red 1.5Kg Pks", "Oranges 2Kg Net", "Oranges 2Kg Pkts", "Lemon per kg", "Lemons Per Kg", "Apple Top Red Per Kg"];
  const index = indexForOrders(names.map((name, i) => ({ id: `p${i}`, code: `${i}`, name, unit: "KG", category: "Fruits" })));
  const line = (id: string, code: string | null, productName: string | null, wording: string, unit: string, ordered: string, price = "2.00"): PreviewOrderLine => ({ id, code, productName, wording, unit, ordered, price });
  const inv = (id: string, code: string, description: string, quantity: string, unit: string, orderLineId: string | null = null): PreviewInvoiceLine => ({ id, invoice: "677485", code, description, quantity, unit, orderLineId });

  it("finds the box, the twin code and the customer's own wording, and leaves what was not ordered", () => {
    const p = previewOrder(index, [
      line("a", "0003", "Apple Fuji Per Kg", "APPLE FUJI P/KG", "KG", "18"),
      line("b", "0029", "Fine Beans Per Kg", "BEANS P/KG", "KG", "5"),
      line("c", "0501", "Oranges 2Kg Pkts", "ORANGES 2KG", "PKT", "20", "1.90"),
      line("d", "0013", "Lemon per kg", "LEMONS P/KG", "KG", "10", "1.50"),
    ], [
      inv("1", "0626", "Apples Fuji Mk4 18Kg Box", "1", "BOX"),
      inv("2", "0241", "Fine Beans Lse-Kg", "3", "KG"),
      inv("3", "0500", "Oranges 2Kg Net", "20", "PKT"),
      inv("4", "0546", "Lemons Per Kg", "10", "KG"),
      inv("5", "0609", "Apples C/Red 1.5Kg Pks", "5", "PKT"),
    ]);
    expect(p.paired).toHaveLength(4);
    expect(p.paired[0]).toBe('677485: 1 BOX Apples Fuji Mk4 18Kg Box = 18 KG of "APPLE FUJI P/KG"');
    expect(p).toMatchObject({ shortLines: 1, short: "4.00", extras: ["Apples C/Red 1.5Kg Pks (5 PKT, 677485); nothing like it on the order"], over: [] });
  });
  it("names the order line an unmatched item may be, when its unit is what stands in the way", () => {
    const p = previewOrder(index, [{ ...line("a", "0557", "Grapes R/Seedless 10 X 500G Pnt", "GRAPES RED SEEDLESS 500G", "BOX", "20"), lineNumber: 7 }], [inv("1", "0558", "Grapes R/Seedless 500G Pnt", "20", "PNT")]);
    expect(p.extras).toEqual(['Grapes R/Seedless 500G Pnt (20 PNT, 677485); closest on the order: line 7 "GRAPES RED SEEDLESS 500G", 20 BOX of 0557 Grapes R/Seedless 10 X 500G Pnt']);
  });
  it("never pairs another variety, a line that is already filled, or one of two that fit alike", () => {
    const boxFuji = inv("1", "0626", "Apples Fuji Mk4 18Kg Box", "1", "BOX");
    expect(previewOrder(index, [line("a", "0007", "Apple Top Red Per Kg", "APPLES T/R P/KG", "KG", "18")], [boxFuji]).paired).toEqual([]);
    expect(previewOrder(index, [line("a", "0003", "Apple Fuji Per Kg", "APPLE FUJI P/KG", "KG", "18")], [inv("0", "0003", "Apple Fuji Per Kg", "18", "KG", "a"), boxFuji]).paired).toEqual([]);
    expect(previewOrder(index, [line("a", "0003", "Apple Fuji Per Kg", "APPLE FUJI P/KG", "KG", "18"), line("b", "0624", "Apples Fuji Kg", "FUJI APPLES /KG", "KG", "18")], [boxFuji]).paired).toEqual([]);
  });
});

it("the route file takes two invoices off the orders they were put on, and never both links and unlinks one", () => {
  const f = routeFileSchema.parse(JSON.parse(readFileSync("data/despatch/2026-12-28-invoices.json", "utf8")));
  expect(f.invoices.filter((i) => i.unlink).map((i) => i.invoice)).toEqual(["676413", "676839"]);
  expect(routeFileSchema.safeParse({ invoices: [{ invoice: "1234", customer: "A", order: "X", unlink: "because of its PO" }] }).success).toBe(false);
});
