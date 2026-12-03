import "server-only";
import ExcelJS from "exceljs";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";

/**
 * Milestone 17B -- reads an uploaded cost file (CSV or the first sheet of an
 * .xlsx) into a header row and string cells. Interpretation (which column is
 * what) is NOT decided here: the operator confirms the mapping.
 */

export const MAX_COST_FILE_BYTES = 10 * 1024 * 1024;

export type CostFile = { ok: true; fileName: string; headers: string[]; rows: string[][] } | { ok: false; status: number; message: string };

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "object") {
    if ("result" in value) return cellText((value as { result: ExcelJS.CellValue }).result);
    if ("text" in value && typeof (value as { text?: unknown }).text === "string") return (value as { text: string }).text;
    if ("richText" in value && Array.isArray((value as { richText?: unknown }).richText)) return (value as { richText: { text?: string }[] }).richText.map((p) => p.text ?? "").join("");
  }
  return "";
}

export async function readCostFile(formData: FormData): Promise<CostFile> {
  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, status: 400, message: "Choose a CSV or Excel (.xlsx) file." };
  if (file.size === 0) return { ok: false, status: 400, message: "The file is empty." };
  if (file.size > MAX_COST_FILE_BYTES) return { ok: false, status: 413, message: "The file is larger than 10 MB." };
  const name = file.name.toLowerCase();
  let table: string[][];
  if (name.endsWith(".csv")) {
    table = parseCsvRecords(stripBom(await file.text()));
  } else if (name.endsWith(".xlsx")) {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(Buffer.from(await file.arrayBuffer()) as unknown as ArrayBuffer);
    } catch {
      return { ok: false, status: 400, message: "The Excel file could not be read." };
    }
    const sheet = wb.worksheets[0];
    if (!sheet) return { ok: false, status: 400, message: "The Excel file has no sheet." };
    table = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = row.values as ExcelJS.CellValue[];
      const cells: string[] = [];
      for (let c = 1; c < values.length; c += 1) cells.push(cellText(values[c]).trim());
      table.push(cells);
    });
  } else {
    return { ok: false, status: 400, message: "Only .csv and .xlsx files are supported." };
  }
  const nonEmpty = table.filter((r) => r.some((c) => c.trim() !== ""));
  if (nonEmpty.length < 2) return { ok: false, status: 400, message: "The file needs a header row and at least one data row." };
  const headers = nonEmpty[0].map((h) => h.trim());
  const width = Math.max(...nonEmpty.map((r) => r.length));
  while (headers.length < width) headers.push(`Column ${headers.length + 1}`);
  return { ok: true, fileName: file.name, headers, rows: nonEmpty.slice(1).map((r) => r.map((c) => c.trim())) };
}
