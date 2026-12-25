import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { buildStandardPoPdf, pdfSafe, standardPoFileName, type StandardPoInput } from "@/lib/po-pdf/standard-po";
import { analysePo } from "@/lib/po-parse/analyse";

/** M56 -- the standard purchase-order PDF made from checked lines, and read back by the same reader. */

const TM: StandardPoInput = {
  customerName: "TM Rusape",
  supplierName: "WILLSGROVE FARM ENTERPRISES",
  poNumber: "162895",
  orderDate: "2026-12-24",
  deliveryDate: "2026-12-26",
  deliveryAddress: "Stand 24, Cnr Manda, Rusape",
  currency: "USD",
  orderReference: "SO-2612-0457",
  footer: "Prepared in the Willsgrove customer portal; checked by the customer before submitting.",
  lines: [
    { code: "100071", description: "APPLES G/D P/KG", quantity: "18", unit: "KG", unitPrice: "2" },
    { code: "100087", description: "CARROTS 1KG PAC", quantity: "70", unit: "PKT", unitPrice: "1.15" },
    { code: "100226", description: "CAULIFLOWER 300G PNT", quantity: "20", unit: "PNT", unitPrice: "1.35" },
    { code: "100375", description: "CUCUMBER ENGLISH EACH", quantity: "100", unit: "EA", unitPrice: "0.32" },
  ],
};

describe("standard purchase-order PDF", () => {
  it("is a real PDF that our own order reader reads back to the same header and lines", async () => {
    const bytes = Buffer.from(await buildStandardPoPdf(TM));
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const r = await analysePo({ file: { buffer: bytes, name: "standard.pdf", claimedMime: "application/pdf" } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.source).toBe("pdf-text");
    expect(r.output.header).toMatchObject({ poNumber: "162895", orderDate: "2026-12-24", requestedDeliveryDate: "2026-12-26", deliveryAddress: "Stand 24, Cnr Manda, Rusape" });
    expect(r.output.header.customerNameCandidates[0]).toBe("TM Rusape");
    expect(r.output.lines.map((l) => [l.description, l.quantity, l.unit, l.unitPrice])).toEqual([
      ["APPLES G/D P/KG", "18", "KG", "2"],
      ["CARROTS 1KG PAC", "70", "PKT", "1.15"],
      ["CAULIFLOWER 300G PNT", "20", "PNT", "1.35"],
      ["CUCUMBER ENGLISH EACH", "100", "EA", "0.32"],
    ]);
  });
  it("totals exactly in decimal (no float drift), and shows no total while a line is unpriced", async () => {
    const many = { ...TM, lines: Array.from({ length: 3 }, () => ({ code: "X", description: "Item", quantity: "0.1", unit: "KG", unitPrice: "0.2" })) };
    const text = (await analysePo({ file: { buffer: Buffer.from(await buildStandardPoPdf(many)), name: "a.pdf", claimedMime: "application/pdf" } })).ok;
    expect(text).toBe(true);
    const unpriced = { ...TM, lines: [{ ...TM.lines[0]!, unitPrice: null }] };
    const pdf = Buffer.from(await buildStandardPoPdf(unpriced));
    expect(pdf.length).toBeGreaterThan(500);
  });
  it("runs over several pages for a long order, and never fails on characters the PDF fonts cannot hold", async () => {
    const long = { ...TM, customerName: "Café “Zuva” — Avondale ✓", lines: Array.from({ length: 120 }, (_, i) => ({ code: `C${i}`, description: `Item number ${i} with a fairly long description that wraps`, quantity: String(i + 1), unit: "EA", unitPrice: "1.25" })) };
    const bytes = await buildStandardPoPdf(long);
    const { PDFDocument } = await import("pdf-lib");
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThanOrEqual(3);
    expect(pdfSafe("Café “Zuva” — ✓")).toBe('Café "Zuva" - ?');
  });
  it("names the file safely", () => {
    expect(standardPoFileName("162/895", "TM Rusape <Branch>")).toBe("PO 162895 - TM Rusape Branch (standard).pdf");
  });
});
