import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { previewOrder } from "@/lib/invoice-first/route-batch-core";
import { wrongProducts, type PricedInvoiceLine, type WordedOrderLine } from "@/lib/invoice-reconciliation/pair-by-meaning";
import { indexForOrders } from "@/lib/matching/order-match";

const D = (v: string) => new Prisma.Decimal(v);
const names: [string, string, string][] = [["0602", "Apples C/Pink Econo (1.5Kg Pack)", "PKT"], ["0597", "Apples C.Pink 8 X 1.5Kg - Econo", "BOX"], ["0607", "Apples C/Pink Per Kg", "KG"], ["0598", "Apples C.Pink Mk4 18Kg Box", "BOX"], ["0609", "Apples C/Red 1.5Kg Pks", "PKT"], ["0613", "Apples C/Red 6's", "PKT"], ["0558", "Grapes R/Seedless 500G Pnt", "PNT"], ["0559", "Grapes Red Seedless J/P", "BOX"], ["0562", "Grapes Red Globe 500G Pnt", "PNT"], ["0150", "Broccoli Pnt 300G", "PNT"]];
const index = indexForOrders(names.map(([code, name, unit]) => ({ id: code, code, name, unit, category: null })));
const inv = (id: string, description: string, unit: string, quantity: string, price: string): PricedInvoiceLine => ({ id, description, unit, quantity: D(quantity), price: D(price) });
const ord = (orderLineId: string, wording: string, ordered: string, price: string): WordedOrderLine => ({ orderLineId, wording, ordered: D(ordered), open: D(ordered), price: D(price) });

describe("M84 an order line pointing at the wrong SAP product", () => {
  it("takes the invoice's product when words, quantity and price agree (the real cases of 28 December)", () => {
    expect(wrongProducts(index, [inv("i", "Apples C/Pink Econo (1.5Kg Pack)", "PKT", "32", "2.70")], [ord("4", "APPLES CRISP PINK 1.5KG", "32", "2.70"), ord("5", "APPLES CRISP PINK P/KG", "18", "2.00")])).toEqual([{ invoiceLineId: "i", orderLineId: "4" }]);
    expect(wrongProducts(index, [inv("i", "Grapes R/Seedless 500G Pnt", "PNT", "20", "2.70")], [ord("24", "GRAPES RED GLOBE 500G PNT", "30", "2.95"), ord("25", "GRAPES RED SEEDLESS 500G", "20", "2.95")])).toEqual([{ invoiceLineId: "i", orderLineId: "25" }]);
  });
  it("never for another size or variety, another quantity, or a price that is far off", () => {
    expect(wrongProducts(index, [inv("i", "Apples C/Red 1.5Kg Pks", "PKT", "5", "2.70")], [ord("66", "RED APPLES 6S", "5", "2.65")])).toEqual([]);
    expect(wrongProducts(index, [inv("i", "Grapes R/Seedless 500G Pnt", "PNT", "4", "3.90")], [ord("2", "Grapes Red Globe 500G Pnt", "4", "3.90")])).toEqual([]);
    expect(wrongProducts(index, [inv("i", "Apples C/Pink Econo (1.5Kg Pack)", "PKT", "16", "2.70")], [ord("4", "APPLES CRISP PINK 1.5KG", "32", "2.70")])).toEqual([]);
    expect(wrongProducts(index, [inv("i", "Apples C/Pink Econo (1.5Kg Pack)", "PKT", "32", "2.70")], [ord("4", "APPLES CRISP PINK 1.5KG", "32", "22.00")])).toEqual([]);
  });
  it("never when two lines could be it", () => {
    expect(wrongProducts(index, [inv("i", "Apples C/Pink Econo (1.5Kg Pack)", "PKT", "32", "2.70")], [ord("4", "APPLES CRISP PINK 1.5KG", "32", "2.70"), ord("9", "APPLES CRISP PINK 1.5KG", "32", "2.70")])).toEqual([]);
  });
  it("the preview shows the correction only when the PO numbers are the same", () => {
    const lines = [{ id: "4", lineNumber: 4, code: "0597", productName: "Apples C.Pink 8 X 1.5Kg - Econo", wording: "APPLES CRISP PINK 1.5KG", unit: "BOX", ordered: "32", price: "2.70" }];
    const invoice = [{ id: "i", invoice: "677485", code: "0602", description: "Apples C/Pink Econo (1.5Kg Pack)", unit: "PKT", quantity: "32", price: "2.70", orderLineId: null }];
    expect(previewOrder(index, lines, invoice, true)).toMatchObject({ shortLines: 0, extras: [], corrected: [expect.stringMatching(/becomes 0602/)] });
    expect(previewOrder(index, lines, invoice)).toMatchObject({ shortLines: 1, corrected: [] });
  });
});
