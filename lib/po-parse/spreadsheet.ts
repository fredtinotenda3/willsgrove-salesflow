/**
 * Excel (.xlsx / .xlsm) and CSV purchase orders.
 *
 * A customer's spreadsheet PO is rarely a clean table starting at A1: it has
 * a letterhead, "Deliver to", PO number and dates above the table, sometimes
 * totals below and several sheets. Instead of a separate, stricter parser,
 * each sheet is rendered as column-aligned text -- exactly the shape a PDF's
 * text layer gives -- and handed to the same reader (header block + table
 * detection + quantity x price reconciliation). One set of rules, every
 * format.
 */
import ExcelJS from "exceljs";

const MAX_ROWS_PER_SHEET = 2000;
const MAX_COLUMNS = 40;
const MAX_CELL_CHARS = 80;

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(6)));
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") {
    if ("richText" in value && Array.isArray((value as { richText?: unknown }).richText)) {
      return (value as { richText: Array<{ text?: string }> }).richText.map((p) => p.text ?? "").join("");
    }
    if ("result" in value) return cellText((value as { result: ExcelJS.CellValue }).result ?? null);
    if ("text" in value && typeof (value as { text?: unknown }).text === "string") return (value as { text: string }).text;
    if ("error" in value) return "";
    return "";
  }
  return String(value);
}

/**
 * Renders a grid as fixed-width text lines, columns separated by 3+ spaces,
 * every value starting exactly under its column's left edge (so header and
 * data line up regardless of number formatting). Column widths come from
 * rows with 2+ filled cells only: a merged title in A1 must not widen
 * column A for the whole sheet.
 */
export function renderGrid(rows: string[][]): string[] {
  const clean = rows
    .map((r) => r.slice(0, MAX_COLUMNS).map((c) => c.replace(/\s+/g, " ").trim().slice(0, MAX_CELL_CHARS)))
    .filter((r) => r.some((c) => c !== ""));
  const width: number[] = [];
  for (const r of clean) {
    if (r.filter((c) => c !== "").length < 2) continue;
    r.forEach((c, i) => (width[i] = Math.max(width[i] ?? 0, c.length)));
  }
  return clean.map((r) => {
    if (r.filter((c) => c !== "").length < 2) return r.find((c) => c !== "") ?? "";
    let line = "";
    for (let i = 0; i < r.length; i++) line += (r[i] ?? "").padEnd(width[i] ?? 0) + "   ";
    return line.replace(/\s+$/, "");
  });
}

export type SheetText = { name: string; lines: string[] };

export async function readWorkbookAsText(buffer: Buffer): Promise<{ ok: true; sheets: SheetText[] } | { ok: false; message: string }> {
  const workbook = new ExcelJS.Workbook();
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- ExcelJS's Buffer typing predates Node's generic Buffer
    await workbook.xlsx.load(buffer as any);
  } catch {
    return { ok: false, message: "This Excel file could not be opened. Save it as .xlsx (Excel Workbook) and upload it again." };
  }
  const sheets: SheetText[] = [];
  for (const sheet of workbook.worksheets) {
    if (sheet.state === "hidden" || sheet.state === "veryHidden") continue;
    const rows: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber > MAX_ROWS_PER_SHEET) return;
      const out: string[] = [];
      for (let c = 1; c <= Math.min(row.cellCount, MAX_COLUMNS); c++) {
        const cell = row.getCell(c);
        // A merged range repeats its value in every cell; keep it once (in the top-left cell).
        out.push(cell.isMerged && cell.master !== cell ? "" : cellText(cell.value));
      }
      rows.push(out);
    });
    if (rows.length > 0) sheets.push({ name: sheet.name, lines: renderGrid(rows) });
  }
  return sheets.length > 0 ? { ok: true, sheets } : { ok: false, message: "The Excel file has no rows to read." };
}

/** RFC 4180 CSV (quoted fields, embedded commas/quotes/newlines); also accepts ; or tab separated files. */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = { ",": (firstLine.match(/,/g) ?? []).length, ";": (firstLine.match(/;/g) ?? []).length, "\t": (firstLine.match(/\t/g) ?? []).length };
  const sep = (Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ",") as string;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length >= MAX_ROWS_PER_SHEET) break;
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
