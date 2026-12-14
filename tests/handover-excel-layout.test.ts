import { describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/storage", () => ({ getStorageDriver: () => ({}) }));

describe("SAP invoice handover workbook", () => {
  it("keeps every row and quantity, totals per unit, and lists flagged lines", async () => {
    const { buildExcelBuffer } = await import("@/lib/handover/generate-handover");
    const rows = [
      { lineNumber: 1, originalDescription: "apples", sapItemCode: "8104", officialDescription: "APPLE FUJI 1.5KG", quantity: "32", unit: "PNT", unitCost: null, matched: true, note: null },
      { lineNumber: 2, originalDescription: "bananas", sapItemCode: "8200", officialDescription: "BANANAS P/KG", quantity: "12.5", unit: "KG", unitCost: null, matched: true, note: null },
      { lineNumber: 3, originalDescription: "mystery veg", sapItemCode: null, officialDescription: null, quantity: "3", unit: "PNT", unitCost: null, matched: false, note: "No SAP item matched" },
    ];
    const order = {
      orderId: "o1", reference: "ORD-1", customerName: "TM Supermarkets - Bindura", customerSapCode: "HREC670", customerPoReference: "180506", currency: "USD",
      orderDate: "2026-11-26", requestedDeliveryDate: "2026-11-26", pickingSessionId: "p1", authorizedByName: "Admin", authorizedAt: "2026-11-26T10:00:00Z",
    };
    const buffer = await buildExcelBuffer(order, rows, "HND-1");
    const wb = new ExcelJS.Workbook();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await wb.xlsx.load(buffer as any);
    const sheet = wb.getWorksheet("Handover")!;
    const values: string[][] = [];
    const numbers: number[] = [];
    sheet.eachRow((row) => {
      numbers.push(row.number);
      values.push((row.values as unknown[]).slice(1).map((v) => (v == null ? "" : String(v))));
    });
    const headerIndex = values.findIndex((r) => r[1] === "SAP Item Code" && r[2] === "Description" && r[3] === "Quantity");
    expect(headerIndex).toBeGreaterThan(0);
    const data = values.slice(headerIndex + 1, headerIndex + 4);
    expect(data.map((r) => [r[1], r[2], r[3], r[4]])).toEqual([
      ["8104", "APPLE FUJI 1.5KG", "32", "PNT"],
      ["8200", "BANANAS P/KG", "12.5", "KG"],
      ["", "mystery veg", "3", "PNT"],
    ]);
    const flat = values.map((r) => r.join("|"));
    expect(flat.some((r) => r.includes("Total quantity (PNT)|35|PNT"))).toBe(true);
    expect(flat.some((r) => r.includes("Total quantity (KG)|12.5|KG"))).toBe(true);
    expect(flat.some((r) => r.includes("Lines needing attention before processing"))).toBe(true);
    expect(flat.some((r) => r.includes("No SAP item matched"))).toBe(true);
    expect(sheet.views[0]).toMatchObject({ state: "frozen", ySplit: numbers[headerIndex] });
  });
});

describe("handover workbook with the Unit Cost column", () => {
  it("adds a numeric Unit Cost column only when asked", async () => {
    const { buildExcelBuffer } = await import("@/lib/handover/generate-handover");
    const rows = [{ lineNumber: 1, originalDescription: "apples", sapItemCode: "8104", officialDescription: "APPLE FUJI P/KG", quantity: "32", unit: "KG", unitCost: "1.3500", matched: true, note: null }];
    const order = { orderId: "o1", reference: "ORD-1", customerName: "C", customerSapCode: "X", customerPoReference: null, currency: "USD", orderDate: null, requestedDeliveryDate: null, pickingSessionId: "p1", authorizedByName: "A", authorizedAt: "" };
    const read = async (includeCost: boolean) => {
      const wb = new ExcelJS.Workbook();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await wb.xlsx.load((await buildExcelBuffer(order, rows, "HND-1", { includeCost })) as any);
      const out: unknown[][] = [];
      wb.getWorksheet("Handover")!.eachRow((r) => out.push((r.values as unknown[]).slice(1)));
      return out;
    };
    const withCost = await read(true);
    const head = withCost.find((r) => r[1] === "SAP Item Code")!;
    expect(head[6]).toBe("Unit Cost (USD)");
    expect(withCost.find((r) => r[1] === "8104")![6]).toBe(1.35);
    const without = await read(false);
    expect(JSON.stringify(without)).not.toContain("Unit Cost");
    expect(JSON.stringify(without)).not.toContain("1.35");
  });
});
