import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("server-only", () => ({}));

import { analysePo } from "@/lib/po-parse/analyse";
import { classifyHeaderLabel, parseTable } from "@/lib/po-parse/table-parser";
import { sellingUnitFromName } from "@/lib/po-parse/units";

/**
 * M56 -- the order reader shared by the New order page and the customer portal, on a real TM purchase order and on
 * the small spreadsheet orders customers send. (The TM PO is the customer's own document, kept as a test fixture.)
 */
describe("a TM purchase order (PDF with a text layer)", () => {
  it("is read without AI: header and all 12 lines with the customer's description, quantity and price", async () => {
    const r = await analysePo({ file: { buffer: readFileSync("tests/fixtures/po/tm-rusape-po.pdf"), name: "tm-rusape-po.pdf", claimedMime: "application/pdf" } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.source).toBe("pdf-text");
    expect(r.output.header).toMatchObject({ poNumber: "162895", orderDate: "2026-12-24", requestedDeliveryDate: "2026-12-25", deliveryAddress: "Stand 24, Cnr Manda, Rusape", currency: "USD" });
    expect(r.output.header.customerNameCandidates[0]).toBe("TM Rusape");
    expect(r.output.lines.map((l) => [l.description, l.quantity, l.unitPrice])).toEqual([
      ["APPLES G/D P/KG", "18", "2"],
      ["APPLES T/R P/KG", "18", "2.3"],
      ["BABY MARROW 250G", "10", "0.45"],
      ["CARROTS 1KG PAC", "70", "1.15"],
      ["CARROTS 500G PACK/PNT", "100", "0.6"],
      ["CAULIFLOWER 300G PNT", "20", "1.35"],
      ["CUCUMBER ENGLISH EACH", "100", "0.32"],
      ["KIWI FRUIT P/KG", "5", "8"],
      ["LETTUCE", "40", "0.75"],
      ["MIXED GRAPES 500G PNT", "10", "2.3"],
      ["ORANGE 4KG", "5", "3.7"],
      ["ORANGES P/KG", "10", "0.85"],
    ]);
  });
  it("its units come from the end of each description; a bare pack size states none (the SAP product's unit applies)", () => {
    const units = ["APPLES G/D P/KG", "CARROTS 1KG PAC", "CARROTS 500G PACK/PNT", "CAULIFLOWER 300G PNT", "CUCUMBER ENGLISH EACH", "BABY MARROW 250G", "LETTUCE", "ORANGE 4KG"].map(sellingUnitFromName);
    expect(units).toEqual(["KG", "PKT", "PNT", "PNT", "EA", null, null, null]);
  });
});

describe("small spreadsheet orders", () => {
  it("a column headed Unit or UOM is the unit, not a second quantity", () => {
    expect(classifyHeaderLabel("Unit")).toBe("unit");
    expect(classifyHeaderLabel("UOM")).toBe("unit");
    expect(classifyHeaderLabel("Units")).toBe("qty");
    expect(classifyHeaderLabel("Unit Price")).toBe("price");
  });
  it("rows with single-digit quantities are lines, not more header rows", () => {
    const t = parseTable(["Description       Qty   Unit", "Butternut large   5     kgs", "Tomato box        2     boxes", "Lettuce           9     each"]);
    expect(t?.lines.map((l) => [l.description, l.quantity, l.unit])).toEqual([
      ["Butternut large", "5", "KG"],
      ["Tomato box", "2", "BOX"],
      ["Lettuce", "9", "EA"],
    ]);
  });
  it("a CSV order reads the same way through the full reader", async () => {
    const csv = Buffer.from("Description,Qty,Unit,Price\nButternut large,5,kgs,0.85\nTomato box,2,boxes,7.50\n");
    const r = await analysePo({ file: { buffer: csv, name: "order.csv", claimedMime: "text/csv" } });
    expect(r.ok && r.output.mode).toBe("table");
    if (!r.ok) return;
    expect(r.output.lines.map((l) => [l.description, l.quantity, l.unit, l.unitPrice])).toEqual([
      ["Butternut large", "5", "KG", "0.85"],
      ["Tomato box", "2", "BOX", "7.5"],
    ]);
  });
  it("a scanned PDF with no text needs the vision reader and says so -- it never returns invented lines", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
    const key = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const r = await analysePo({ file: { buffer: pdf, name: "scan.pdf", claimedMime: "application/pdf" } });
      expect(r).toMatchObject({ ok: false, code: "NEEDS_VISION_KEY" });
    } finally {
      if (key !== undefined) process.env.ANTHROPIC_API_KEY = key;
    }
  });
});
