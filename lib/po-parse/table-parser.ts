/**
 * Tabular purchase orders (PDF text layer, OCR, pasted spreadsheet rows).
 *
 * Built to survive the many ERP print layouts customers send (Willsgrove's
 * own retail customers print from at least two different systems):
 *
 *  1. Header detection reads headers that WRAP over several printed rows
 *     ("Qty. to / Receive", "Direct Unit / Cost", "Origin / al No.") by
 *     merging the header-like rows above a header row column by column,
 *     then classifies each column by what its full label contains --
 *     "Quantity" is the order quantity, "Qty. to Receive/Invoice" are
 *     not; "Direct Unit Cost" is the price; "Line Amount" is the line value.
 *  2. Each data cell is placed in the column whose label span it sits
 *     closest to (numbers are right-aligned, so spans, not left edges).
 *  3. Arithmetic reconciliation: quantity x unit price must equal the line
 *     amount. When the layout makes column placement ambiguous, the
 *     numbers that satisfy that identity win -- so a line amount (32.80)
 *     is never mistaken for a quantity (10). Rows whose numbers cannot be
 *     reconciled are kept but flagged.
 *  4. Wrapped item codes ("18530" with "2" on the next printed line) are
 *     joined back together; totals, VAT summaries, page furniture and
 *     repeated page headers end or skip the table.
 */
import type { ParsedLine } from "@/lib/po-parse/types";
import { canonicalUnit, parsePackSize, parseQuantityNumber, toDecimalString } from "@/lib/po-parse/units";
import { splitCells, type Cell } from "@/lib/po-parse/header";

type ColumnKind = "code" | "description" | "qty" | "unit" | "price" | "pack" | "value" | "ignore";
type Column = { kind: ColumnKind; label: string; start: number; end: number };

/** Classify a (possibly merged, multi-row) header label. Order matters: first match wins. */
export function classifyHeaderLabel(raw: string): ColumnKind | null {
  const t = raw.toLowerCase().replace(/\s+/g, " ").trim();
  if (t === "") return null;
  // Quantities that are NOT the ordered quantity.
  if (/\b(to\s*receive|to\s*invoice|received|invoiced|outstanding|back\s*order|delivered|shipped|qty\.?\s*to)\b/.test(t)) return "ignore";
  if (/\b(disc|discount|allow|vat|tax|identifier|posting|type|line\s*no|#)\b|%/.test(t) && !/amount|value|total/.test(t)) return "ignore";
  if (/\b(barcode|ean|sku|plu|item\s*code|product\s*code|stock\s*code|code|item\s*no|original\s*no|origin\s*al\s*no|^no\.?$|art(icle)?\s*no)\b/.test(t)) return "code";
  if (/\b(supp(lier)?\s*ref|vendor\s*(code|item)|ref)\b/.test(t)) return "ignore";
  if (/\b(description|desc|product|item|details?|article)\b/.test(t)) return "description";
  if (/\b(unit\s*(cost|price)|price|cost|rate)\b/.test(t)) return "price";
  if (/\b(amount|line\s*value|line\s*total|value|total|ext)\b/.test(t)) return "value";
  // M56: a column headed just "Unit" / "UOM" is the unit of measure. Checked BEFORE the quantity rule below, whose
  // "units?" (for a "Units" count column) used to swallow it -- every unit in such a file was then lost.
  if (/^(uom|u\/m|unit|unit of measure|measure)$/.test(t)) return "unit";
  if (/\b(qty|quantity|qnty|ordered|order\s*qty|units?)\b/.test(t)) return "qty";
  if (/\b(uom|unit|measure)\b/.test(t)) return "unit";
  if (/\b(pack|case\s*size)\b/.test(t)) return "pack";
  return null;
}

const NUMERIC = /^-?\d[\d,]*(?:\.\d+)?$/;

function num(text: string | undefined | null): number | null {
  if (!text) return null;
  const clean = text.replace(/[@$]/g, "").trim();
  if (!NUMERIC.test(clean)) return null;
  return parseQuantityNumber(clean.replace(/,(?=\d{3}\b)/g, ""));
}

const looksLikeHeaderRow = (cells: Cell[]) => cells.length > 0 && cells.every((c) => !/\d{2,}/.test(c.text) || /^(qty|no)\b/i.test(c.text));

type HeaderRow = { index: number; columns: Column[] };

function wordsOf(line: string): Cell[] {
  const out: Cell[] = [];
  const re = /\S+/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line.replace(/\t/g, "    "))) !== null) out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
  return out;
}

/**
 * A header row has a description column plus a quantity/price/value column.
 * Labels from up to two header-like rows directly above are merged into the
 * cells they overlap ("Direct Unit" + "Cost" -> "Direct Unit Cost").
 */
function findHeaderRows(lines: string[]): HeaderRow[] {
  const rows: HeaderRow[] = [];
  for (let index = 0; index < lines.length; index++) {
    const cells = splitCells(lines[index]!);
    if (cells.length < 2 || !looksLikeHeaderRow(cells)) continue;
    // M56: a header row must label itself -- at least two of its own cells, and at least half of them, read as column
    // headings. Without this, a data row whose numbers are all single digits ("Butternut large   5   kgs") "looked
    // like" a header, borrowed the real header's labels from the row above, and ended the table before its first line:
    // every small spreadsheet order (quantities under 10) then fell back to free-text reading.
    const own = cells.filter((c) => classifyHeaderLabel(c.text) !== null).length;
    if (own < 2 || own * 2 < cells.length) continue;
    // Rows above are read word by word: wrapped header fragments are often
    // printed one space apart ("Qty. to Qty. to Direct Unit Disc.") and
    // must still land on the right column below.
    const above = [index - 1, index - 2]
      .filter((i) => i >= 0)
      .filter((i) => looksLikeHeaderRow(splitCells(lines[i]!)))
      .map((i) => wordsOf(lines[i]!))
      .filter((w) => w.length > 0);
    const columns: Column[] = cells.map((cell) => {
      const parts: string[] = [];
      for (const row of [...above].reverse()) {
        for (const a of row) if (a.start < cell.end + 1 && a.end > cell.start - 1) parts.push(a.text);
      }
      parts.push(cell.text);
      const label = parts.join(" ");
      const kind = classifyHeaderLabel(label) ?? classifyHeaderLabel(cell.text) ?? "ignore";
      return { kind, label, start: cell.start, end: cell.end };
    });
    // Two "description"-ish labels (e.g. "Item" type column + "Description"): the one literally called description wins.
    const descs = columns.filter((c) => c.kind === "description");
    if (descs.length > 1) {
      const keep = descs.find((c) => /desc/i.test(c.label)) ?? descs[descs.length - 1]!;
      for (const c of descs) if (c !== keep) c.kind = "ignore";
    }
    for (const kind of ["qty", "price", "value", "code"] as const) {
      const same = columns.filter((c) => c.kind === kind);
      // Prefer the plainest label ("Quantity" over "Order Quantity Base").
      if (same.length > 1) {
        same.sort((a, b) => a.label.length - b.label.length);
        for (const c of same.slice(1)) c.kind = "ignore";
      }
    }
    const has = (k: ColumnKind) => columns.some((c) => c.kind === k);
    if (has("description") && (has("qty") || (has("price") && has("value")))) rows.push({ index, columns });
  }
  return rows;
}

const STOP_ROW =
  /^\s*(total\b|total\s*lines|total\s*units|order\s*totals?|sub\s*-?\s*total|grand\s*total|vat\s*amount|vat\s*amount\s*specification|amount\s*due|comment|managers?\s*signature|signature|authori[sz]ed|notes?\s*:)/i;
const FURNITURE =
  /^\s*(?:\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}|purchase\s*(order|document)\b|supplier\b|tel\s*no|fax\s*no|order\s*status|deliver\s*to|date\s*ordered|order\s*no|expected\s*delivery|page\s*\d)/i;

type Placed = { col: Column | null; cell: Cell };

function place(cells: Cell[], columns: Column[]): Placed[] {
  return cells.map((cell) => {
    let best: Column | null = null;
    let bestScore = -Infinity;
    for (const col of columns) {
      const overlap = Math.min(cell.end, col.end) - Math.max(cell.start, col.start);
      const gap = overlap > 0 ? 0 : Math.max(col.start - cell.end, cell.start - col.end);
      // Numbers sit right-aligned under (or just past) their header; text starts under its header.
      const isNum = NUMERIC.test(cell.text);
      const edge = isNum ? Math.abs(cell.end - col.end) : Math.abs(cell.start - col.start);
      const score = overlap > 0 ? 100 + overlap - edge * 0.1 : -gap * 2 - edge * 0.5;
      if (score > bestScore) {
        bestScore = score;
        best = col;
      }
    }
    return { col: bestScore > -24 ? best : null, cell };
  });
}

const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);

/**
 * Pick (qty, price, value) from the row's numbers so that qty x price = value.
 * The header placement is the first guess; arithmetic decides when it disagrees.
 */
function reconcile(numbers: number[], guess: { qty: number | null; price: number | null; value: number | null }) {
  const { qty, price, value } = guess;
  if (qty !== null && price !== null && value !== null && close(qty * price, value)) return { qty, price, value, reconciled: true };
  if (price !== null && value !== null && price > 0) {
    const q = numbers.find((n) => n > 0 && close(n * price, value));
    if (q !== undefined) return { qty: q, price, value, reconciled: true };
  }
  // Search every pair before the line value (rightmost number) for q x p = v.
  const v = value ?? numbers[numbers.length - 1] ?? null;
  if (v !== null) {
    for (let i = 0; i < numbers.length; i++) {
      for (let j = 0; j < numbers.length; j++) {
        if (i === j) continue;
        const q = numbers[i]!;
        const p = numbers[j]!;
        if (q > 0 && p > 0 && numbers.indexOf(v) !== i && numbers.indexOf(v) !== j && close(q * p, v)) {
          // Quantities are usually the earlier column, prices carry decimals.
          return { qty: q, price: p, value: v, reconciled: true };
        }
      }
    }
  }
  return { qty, price, value, reconciled: false };
}

function parseRow(line: string, columns: Column[], lineNumber: number): ParsedLine | null {
  if (line.trim() === "" || FURNITURE.test(line)) return null;
  const cells = splitCells(line).filter((c) => c.text !== "@");
  if (cells.length < 2) return null;

  const placed = place(cells, columns);
  const textOf = (kind: ColumnKind) =>
    placed
      .filter((p) => p.col?.kind === kind)
      .map((p) => p.cell.text)
      .join(" ")
      .trim();

  let description = textOf("description");
  let code: string | null = textOf("code") || null;
  // Text that drifted into number columns, or unplaced text, belongs to the description.
  if (!description) {
    const words = placed.filter((p) => !NUMERIC.test(p.cell.text) && p.col?.kind !== "ignore" && p.col?.kind !== "unit");
    description = words.map((p) => p.cell.text).join(" ");
  }
  if (code && !/\d/.test(code)) {
    description = `${code} ${description}`.trim();
    code = null;
  }
  description = description.replace(/\s+/g, " ").trim();
  if (!/[A-Za-z]{2}/.test(description)) return null;

  const numberCells = placed.filter((p) => NUMERIC.test(p.cell.text) && p.col?.kind !== "code");
  const numbers = numberCells.map((p) => num(p.cell.text)!).filter((n) => n !== null);
  const pick = (kind: ColumnKind) => {
    const p = numberCells.find((x) => x.col?.kind === kind);
    return p ? num(p.cell.text) : null;
  };
  const r = reconcile(numbers, { qty: pick("qty"), price: pick("price"), value: pick("value") });

  const warnings: string[] = [];
  if (r.qty === null || r.qty <= 0) warnings.push("No quantity found on this row.");
  else if (!r.reconciled && r.price !== null && r.value !== null) warnings.push("Quantity x price does not equal the line amount on the PO -- check the quantity.");

  const pack = parsePackSize(description);
  return {
    lineNumber,
    rawText: line.trim().replace(/\s{2,}/g, "  "),
    description,
    quantity: toDecimalString(r.qty),
    unit: canonicalUnit(textOf("unit")),
    packSize: pack ? pack.label : null,
    measureOnly: false,
    unitPrice: toDecimalString(r.price),
    customerItemCode: code && code.length <= 30 ? code : null,
    confidence: r.qty !== null && r.qty > 0 ? (r.reconciled ? 0.95 : 0.8) : 0.4,
    warnings,
  };
}

export type TableResult = { lines: ParsedLine[]; headerLineIndex: number } | null;

/** Returns null when no table header is found (caller falls back to free-text parsing). */
export function parseTable(lines: string[]): TableResult {
  const headers = findHeaderRows(lines);
  if (headers.length === 0) return null;

  const out: ParsedLine[] = [];
  const first = headers[0]!;

  for (let h = 0; h < headers.length; h++) {
    const header = headers[h]!;
    const end = headers[h + 1]?.index ?? lines.length;
    const codeCol = header.columns.find((c) => c.kind === "code");
    let previous: ParsedLine | null = null;
    for (let i = header.index + 1; i < end; i++) {
      const line = lines[i]!;
      if (STOP_ROW.test(line) || STOP_ROW.test(line.trim())) break;
      const cells = splitCells(line);
      // Wrapped continuation of the previous row's item code ("18530" / "2").
      if (previous && codeCol && cells.length >= 1 && /^\d{1,3}$/.test(cells[0]!.text) && cells[0]!.start < codeCol.end + 3 && cells[0]!.end > codeCol.start - 3) {
        if (previous.customerItemCode && /^\d+$/.test(previous.customerItemCode)) previous.customerItemCode += cells[0]!.text;
        continue;
      }
      const row = parseRow(line, header.columns, out.length + 1);
      if (row && (row.quantity !== null || row.customerItemCode !== null)) {
        row.lineNumber = out.length + 1;
        out.push(row);
        previous = row;
      } else if (cells.length > 0) {
        previous = null;
      }
    }
  }
  if (out.length === 0) return null;
  return { lines: out, headerLineIndex: first.index };
}
