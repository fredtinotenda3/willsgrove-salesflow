import ExcelJS from "exceljs";

/** Milestone 93 -- report tables as an Excel file: one sheet per table, bold frozen headings, money as numbers so it can be added up. */
export type Sheet = { title: string; head: string[]; rows: (string | number | null)[][]; /** Columns with money, by index. */ money?: number[] };
const MONEY = "#,##0.00;[Red]-#,##0.00";

/** Excel sheet names: max 31 chars, no []:*?/\ and unique. */
export function sheetName(title: string, used: Set<string>): string {
  const base = title.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 28) || "Sheet";
  let name = base;
  let i = 2;
  while (used.has(name.toLowerCase())) name = `${base.slice(0, 26)} ${i++}`;
  used.add(name.toLowerCase());
  return name;
}

export async function reportWorkbook(sheets: readonly Sheet[], created: Date): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Willsgrove SalesFlow";
  wb.created = created;
  const used = new Set<string>();
  for (const { title, head, rows, money = [] } of sheets) {
    const ws = wb.addWorksheet(sheetName(title, used), { views: [{ state: "frozen", ySplit: 1 }] });
    ws.addRow(head).font = { bold: true };
    for (const row of rows) ws.addRow(row);
    head.forEach((h, i) => {
      const column = ws.getColumn(i + 1);
      column.width = Math.min(60, rows.reduce((w, row) => Math.max(w, String(row[i] ?? "").length), h.length) + 3);
      if (money.includes(i)) column.numFmt = MONEY;
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
