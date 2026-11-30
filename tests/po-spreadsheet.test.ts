import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/extraction/providers/anthropic", () => ({ createAnthropicProvider: () => null }));

async function samplePo(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Notes").addRow(["Please deliver before 10am"]);
  const ws = wb.addWorksheet("Order");
  ws.addRow(["TM Supermarkets (Pvt) Ltd - Kadoma"]);
  ws.mergeCells("A1:F1");
  ws.addRow(["Purchase Order No:", "PO-77812"]);
  ws.addRow(["Order Date:", new Date(Date.UTC(2026, 10, 30))]);
  ws.addRow(["Delivery Date:", new Date(Date.UTC(2026, 11, 2))]);
  ws.addRow([]);
  ws.addRow(["Item Code", "Description", "UOM", "Qty Ordered", "Unit Price", "Line Total"]);
  for (const [c, d, u, q, p] of [
    ["10045", "Tomatoes 1Kg Pnt", "PNT", 24, 1.2],
    ["10077", "Bananas Per Kg", "KG", 35.5, 0.95],
  ] as const) {
    const r = ws.addRow([c, d, u, q, p, null]);
    r.getCell(6).value = { formula: `D${r.number}*E${r.number}`, result: Number((q * p).toFixed(2)) };
  }
  ws.addRow([null, null, null, null, "Total", 62.53]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("spreadsheet purchase orders", async () => {
  const { analysePo } = await import("@/lib/po-parse/analyse");
  const { parseCsv, renderGrid } = await import("@/lib/po-parse/spreadsheet");

  it("reads an .xlsx PO with a letterhead, header block, formulas and a second sheet", async () => {
    const result = await analysePo({ file: { buffer: await samplePo(), name: "order.xlsx", claimedMime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } });
    if (!result.ok) throw new Error(result.message);
    expect(result.source).toBe("spreadsheet");
    expect(result.output.header.poNumber).toBe("PO-77812");
    expect(result.output.header.orderDate).toBe("2026-11-30");
    expect(result.output.header.requestedDeliveryDate).toBe("2026-12-02");
    expect(result.output.header.customerNameCandidates[0]).toBe("TM Supermarkets (Pvt) Ltd - Kadoma");
    expect(result.output.lines.map((l) => [l.customerItemCode, l.description, l.quantity, l.unit, l.unitPrice])).toEqual([
      ["10045", "Tomatoes 1Kg Pnt", "24", "PNT", "1.2"],
      ["10077", "Bananas Per Kg", "35.5", "KG", "0.95"],
    ]);
  });

  it("reads CSV with quoted commas", async () => {
    const csv = 'Code,Description,Qty,Price,Amount\n10045,"Tomatoes 1Kg, Pnt",24,1.20,28.80\n';
    const result = await analysePo({ file: { buffer: Buffer.from(csv), name: "order.csv", claimedMime: "text/csv" } });
    if (!result.ok) throw new Error(result.message);
    expect(result.output.lines[0]).toMatchObject({ description: "Tomatoes 1Kg, Pnt", quantity: "24", unitPrice: "1.2" });
    expect(parseCsv('a;b\n"x;y";2')).toEqual([["a", "b"], ["x;y", "2"]]);
  });

  it("explains old .xls files instead of failing silently", async () => {
    const xls = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
    const result = await analysePo({ file: { buffer: xls, name: "old.xls", claimedMime: "application/vnd.ms-excel" } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/Save As > Excel Workbook \(\.xlsx\)/);
  });

  it("does not let a merged title widen the columns", () => {
    expect(renderGrid([["A very long merged title over the sheet"], ["Code", "Qty"], ["1", "2"]])).toEqual(["A very long merged title over the sheet", "Code   Qty", "1      2"]);
  });
});
