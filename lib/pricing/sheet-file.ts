import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { detectSheetColumns, readSheetRows, type SheetColumns, type SheetRow, type SheetRowProblem } from "@/lib/pricing/sheet-match-core";
import { detectBookLayout, readBookRows, type BookLayout, type BookRow } from "@/lib/pricing/price-book-core";

/**
 * Milestone 20 -- reads a price sheet (CSV, or the first sheet of an .xlsx)
 * into price rows. The header row is searched for in the first rows because
 * some exports start with a title line ("Willsgroove", then the headers).
 * No server-only import: the same reader serves the screen and the setup
 * script.
 */

export const MAX_SHEET_BYTES = 10 * 1024 * 1024;
export const MAX_SHEET_ROWS = 5000;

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

export type PriceSheet =
  | { ok: true; fileName: string; headers: string[]; columns: SheetColumns; rows: SheetRow[]; problems: SheetRowProblem[] }
  | { ok: false; status: number; message: string };

type Table = { ok: true; table: unknown[][]; sheetName: string } | { ok: false; status: number; message: string };

/**
 * Reads the first worksheet (or a CSV) into rows of cells, keeping blank rows
 * so row numbers match what the person sees. Spreadsheet numbers are kept as
 * numbers (`raw`), so a price is converted to decimal text exactly once, by
 * the price-book reader, never through a lossy string round trip here.
 */
async function readTable(bytes: Uint8Array | ArrayBuffer, fileName: string, raw: boolean): Promise<Table> {
  const size = bytes instanceof ArrayBuffer ? bytes.byteLength : bytes.length;
  if (size === 0) return { ok: false, status: 400, message: "The file is empty." };
  if (size > MAX_SHEET_BYTES) return { ok: false, status: 413, message: "The file is larger than 10 MB." };
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".csv")) return { ok: true, table: parseCsvRecords(stripBom(new TextDecoder("utf-8").decode(bytes))), sheetName: "CSV" };
  if (!lower.endsWith(".xlsx")) return { ok: false, status: 400, message: "Only .csv and .xlsx files are supported." };
  const wb = new ExcelJS.Workbook();
  try {
    const buffer = bytes instanceof ArrayBuffer ? Buffer.from(bytes) : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    return { ok: false, status: 400, message: "The Excel file could not be read." };
  }
  const sheet = wb.worksheets[0];
  if (!sheet) return { ok: false, status: 400, message: "The Excel file has no sheet." };
  const table: unknown[][] = [];
  for (let r = 1; r <= sheet.rowCount; r += 1) {
    const values = sheet.getRow(r).values as ExcelJS.CellValue[];
    const cells: unknown[] = [];
    for (let c = 1; c < values.length; c += 1) cells.push(raw ? rawCell(values[c]) : cellText(values[c]).trim());
    table.push(cells);
  }
  return { ok: true, table, sheetName: sheet.name };
}

/** A cell as a number when the spreadsheet stores a number, else as text. */
function rawCell(value: ExcelJS.CellValue): unknown {
  if (typeof value === "number") return value;
  if (value && typeof value === "object" && "result" in value) return rawCell((value as { result: ExcelJS.CellValue }).result);
  return cellText(value).trim();
}

export type PriceBookFile =
  | { ok: true; fileName: string; sheetName: string; sha256: string; layout: BookLayout; rows: BookRow[] }
  | { ok: false; status: number; message: string };

/**
 * Milestone 31: reads a Selling Prices or Buying Costs book. Recognises the
 * book by its headings (see detectBookLayout), keeps every data row with an
 * explicit status, and fingerprints the file (SHA-256) for the audit trail.
 */
export async function readPriceBook(bytes: Uint8Array | ArrayBuffer, fileName: string): Promise<PriceBookFile> {
  const t = await readTable(bytes, fileName, true);
  if (!t.ok) return t;
  const rows = t.table.map((cells, i) => ({ cells, at: i + 1 })).filter((r) => r.cells.some((c) => String(c ?? "").trim() !== ""));
  const headerAt = rows.slice(0, 10).findIndex((r) => detectBookLayout(r.cells.map((c) => String(c ?? ""))) !== null);
  if (headerAt < 0) return { ok: false, status: 400, message: "Could not find the column headings. A Selling Prices book needs Order Code, Name, Supplier and Nett Cost; a Buying Costs book needs ItemCode, Description and Avg_Cost; any other sheet needs a name column and a price column." };
  const layout = detectBookLayout(rows[headerAt].cells.map((c) => String(c ?? "")))!;
  const body = rows.slice(headerAt + 1);
  if (body.length === 0) return { ok: false, status: 400, message: "The sheet has no data rows." };
  if (body.length > MAX_SHEET_ROWS) return { ok: false, status: 400, message: `The sheet has ${body.length} rows; the limit is ${MAX_SHEET_ROWS}. Split it.` };
  const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes;
  return { ok: true, fileName, sheetName: t.sheetName, sha256: createHash("sha256").update(view).digest("hex"), layout, rows: readBookRows(body, layout) };
}

export async function readPriceSheet(bytes: Uint8Array | ArrayBuffer, fileName: string): Promise<PriceSheet> {
  const t = await readTable(bytes, fileName, false);
  if (!t.ok) return t;
  const table = t.table as string[][];
  // Keep each row's own position in the file so messages say "row 25" as the person sees it.
  const nonEmpty = table.map((cells, i) => ({ cells, at: i + 1 })).filter((r) => r.cells.some((c) => c.trim() !== ""));
  const headerAt = nonEmpty.slice(0, 10).findIndex((r) => detectSheetColumns(r.cells) !== null);
  if (headerAt < 0) return { ok: false, status: 400, message: "Could not find the column headings. The sheet needs an item name column (Product, Name or Item) and a price column (Price, Cost, Buying Cost or Nett Cost)." };
  const headers = nonEmpty[headerAt].cells.map((h) => h.trim());
  const columns = detectSheetColumns(headers)!;
  const body = nonEmpty.slice(headerAt + 1);
  if (body.length === 0) return { ok: false, status: 400, message: "The sheet has no data rows." };
  if (body.length > MAX_SHEET_ROWS) return { ok: false, status: 400, message: `The sheet has ${body.length} rows; the limit is ${MAX_SHEET_ROWS}. Split it.` };
  const read = readSheetRows(body.map((r) => r.cells.map((c) => c.trim())), columns);
  const atRow = (n: number) => body[n - 1]?.at ?? n;
  const rows = read.rows.map((r) => ({ ...r, rowNumber: atRow(r.rowNumber) }));
  const problems = read.problems.map((p) => ({ ...p, rowNumber: atRow(p.rowNumber) }));
  return { ok: true, fileName, headers, columns, rows, problems };
}
