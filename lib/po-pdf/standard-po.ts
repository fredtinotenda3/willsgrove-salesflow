import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

/**
 * M56 -- Willsgrove's standard purchase-order PDF, laid out like the TM purchase orders the team already reads
 * (header block, Deliver To, a line table with code / description / qty / unit / unit cost / line value, totals).
 *
 * It is made FROM THE CHECKED LINES of an order -- the customer's own wording, quantity, unit and price against the
 * SAP item code -- never by converting a spreadsheet's cells into a picture. So an Excel order, a typed portal order
 * and a scanned one all reach the team in the same readable form, and the PDF says exactly what was submitted.
 *
 * Pure: no database, no clock (the caller passes every date), so the same input always gives the same document.
 */

export type StandardPoLine = {
  /** Our SAP item code (never the customer's own code). */
  code: string | null;
  /** The customer's description of the line. */
  description: string;
  quantity: string;
  unit: string;
  /** The customer's unit price (excl. VAT); null = not priced on the order. */
  unitPrice: string | null;
};

export type StandardPoInput = {
  customerName: string;
  supplierName: string;
  poNumber: string;
  orderDate: string; // YYYY-MM-DD
  deliveryDate: string | null; // YYYY-MM-DD
  deliveryAddress: string;
  currency: string;
  orderReference: string | null;
  lines: StandardPoLine[];
  /** Small print at the foot: where the order came from and who checked it. */
  footer: string;
};

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 40;
const INK = rgb(0.09, 0.15, 0.12);
const MUTED = rgb(0.37, 0.42, 0.39);
const RULE = rgb(0.82, 0.85, 0.83);

/** The standard PDF fonts only encode Windows-1252; anything else is replaced so the document always builds. */
export function pdfSafe(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

function ddmmyyyy(iso: string | null): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "-";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** Money with 2 decimals; unit prices keep up to 4 (as written). Decimal strings in, never floats summed loosely. */
function money(v: string | null, decimals = 2): string {
  if (v === null) return "-";
  const n = Number(v);
  if (!Number.isFinite(n)) return "-";
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: decimals });
}

const ZERO = BigInt(0);
const TEN_K = BigInt(10000);

/** qty x price in hundredths of a cent, so a column of line values adds up exactly. */
function lineValueMicro(quantity: string, unitPrice: string): bigint {
  const toMicro = (s: string) => {
    const [i, f = ""] = s.split(".");
    return BigInt(i || "0") * TEN_K + BigInt((f + "0000").slice(0, 4));
  };
  return (toMicro(quantity) * toMicro(unitPrice)) / TEN_K;
}

const microToString = (m: bigint) => {
  const neg = m < ZERO;
  const a = neg ? -m : m;
  return `${neg ? "-" : ""}${a / TEN_K}.${(a % TEN_K).toString().padStart(4, "0")}`;
};

function fit(font: PDFFont, text: string, size: number, width: number): string {
  let t = pdfSafe(text);
  if (font.widthOfTextAtSize(t, size) <= width) return t;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
  return `${t}...`;
}

function wrap(font: PDFFont, text: string, size: number, width: number, maxLines: number): string[] {
  const words = pdfSafe(text).split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= width) cur = next;
    else {
      if (cur) out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  if (out.length > maxLines) {
    const kept = out.slice(0, maxLines);
    kept[maxLines - 1] = fit(font, `${kept[maxLines - 1]} ${out.slice(maxLines).join(" ")}`, size, width);
    return kept;
  }
  return out.length ? out : ["-"];
}

export async function buildStandardPoPdf(input: StandardPoInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(`Purchase Order ${input.poNumber} - ${input.customerName}`));
  doc.setAuthor(pdfSafe(input.customerName));
  doc.setSubject("Purchase order");
  doc.setProducer("Willsgrove SalesFlow");
  doc.setCreator("Willsgrove SalesFlow");
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  // Columns: Item Code | Item Description | Qty | Unit | Unit Cost | Line Value
  const cols = { code: MARGIN, desc: MARGIN + 70, qtyR: 380, unit: 388, priceR: 480, valueR: A4[0] - MARGIN };
  const descWidth = cols.qtyR - 40 - cols.desc;

  const pages: PDFPage[] = [];
  let page = doc.addPage(A4);
  pages.push(page);
  let y = A4[1] - MARGIN;
  const text = (p: PDFPage, t: string, x: number, yy: number, size = 9, font = regular, color = INK) => p.drawText(pdfSafe(t), { x, y: yy, size, font, color });
  const right = (p: PDFPage, t: string, xr: number, yy: number, size = 9, font = regular) => text(p, t, xr - font.widthOfTextAtSize(pdfSafe(t), size), yy, size, font);

  // --- Header block (first page), in the TM layout the order reader already understands: title and supplier on the
  // left; "Deliver To :-" then the customer and the address one part per line on the right, followed by the order
  // details. (A different arrangement reads worse: the reader takes the line after "Deliver To" as the customer.)
  text(page, "Purchase Order", MARGIN, y - 4, 14, bold);
  const rightX = 330;
  const valueX = rightX + 100;
  let ly = y - 30;
  text(page, "Supplier", MARGIN, ly, 9, bold);
  text(page, fit(regular, input.supplierName, 9, 200), MARGIN + 70, ly);
  ly -= 14;
  if (input.orderReference) {
    text(page, "SalesFlow ref", MARGIN, ly, 9, bold);
    text(page, fit(regular, input.orderReference, 9, 200), MARGIN + 70, ly);
    ly -= 14;
  }
  let ry = y - 4;
  text(page, "Deliver To :-", rightX, ry, 9, bold);
  ry -= 14;
  text(page, fit(bold, input.customerName, 9, A4[0] - MARGIN - rightX), rightX, ry, 9, bold);
  ry -= 12;
  const addressParts = input.deliveryAddress.split(/\s*[,\n]\s*/).map((x) => x.trim()).filter(Boolean).slice(0, 5);
  for (const part of addressParts.length ? addressParts : ["-"]) {
    text(page, fit(regular, part, 9, A4[0] - MARGIN - rightX), rightX, ry);
    ry -= 12;
  }
  ry -= 6;
  for (const [k, v] of [["Date Ordered", ddmmyyyy(input.orderDate)], ["Order No", input.poNumber], ["Expected Delivery", ddmmyyyy(input.deliveryDate)]] as const) {
    text(page, k, rightX, ry, 9, bold);
    text(page, fit(regular, v, 9, A4[0] - MARGIN - valueX), valueX, ry);
    ry -= 12;
  }
  y = Math.min(ly, ry) - 16;

  const drawTableHeader = (p: PDFPage, yy: number) => {
    p.drawLine({ start: { x: MARGIN, y: yy + 12 }, end: { x: cols.valueR, y: yy + 12 }, thickness: 0.8, color: INK });
    text(p, "Item Code", cols.code, yy, 8.5, bold);
    text(p, "Item Description", cols.desc, yy, 8.5, bold);
    right(p, "Qty", cols.qtyR, yy, 8.5, bold);
    text(p, "Unit", cols.unit, yy, 8.5, bold);
    right(p, `Unit Cost (${input.currency})`, cols.priceR, yy, 8.5, bold);
    right(p, "Line Value", cols.valueR, yy, 8.5, bold);
    p.drawLine({ start: { x: MARGIN, y: yy - 5 }, end: { x: cols.valueR, y: yy - 5 }, thickness: 0.5, color: RULE });
    return yy - 18;
  };
  y = drawTableHeader(page, y);

  // --- Lines ---------------------------------------------------------------------------------------------------
  let total = ZERO;
  let allPriced = true;
  let units = ZERO;
  for (const line of input.lines) {
    const descLines = wrap(regular, line.description, 9, descWidth, 2);
    const height = 12 * descLines.length + 4;
    if (y - height < MARGIN + 70) {
      page = doc.addPage(A4);
      pages.push(page);
      y = drawTableHeader(page, A4[1] - MARGIN - 12);
    }
    text(page, fit(regular, line.code ?? "-", 9, 66), cols.code, y);
    descLines.forEach((d, i) => text(page, d, cols.desc, y - i * 12));
    right(page, money(line.quantity, 4), cols.qtyR, y);
    text(page, fit(regular, line.unit, 9, 50), cols.unit, y);
    right(page, line.unitPrice === null ? "-" : money(line.unitPrice, 4), cols.priceR, y);
    if (line.unitPrice !== null && /^\d+(\.\d+)?$/.test(line.unitPrice) && /^\d+(\.\d+)?$/.test(line.quantity)) {
      const v = lineValueMicro(line.quantity, line.unitPrice);
      total += v;
      right(page, money(microToString(v)), cols.valueR, y);
    } else {
      allPriced = false;
      right(page, "-", cols.valueR, y);
    }
    if (/^\d+(\.\d+)?$/.test(line.quantity)) units += BigInt(line.quantity.split(".")[0]!);
    y -= height;
    page.drawLine({ start: { x: MARGIN, y: y + 6 }, end: { x: cols.valueR, y: y + 6 }, thickness: 0.3, color: RULE });
  }

  // --- Totals --------------------------------------------------------------------------------------------------
  if (y < MARGIN + 70) {
    page = doc.addPage(A4);
    pages.push(page);
    y = A4[1] - MARGIN - 12;
  }
  y -= 8;
  text(page, `Total Lines: ${input.lines.length}`, MARGIN, y, 9, bold);
  text(page, `Total Units: ${units.toString()}`, MARGIN + 120, y, 9, bold);
  right(page, "Order Total (excl. VAT)", cols.priceR, y, 9, bold);
  right(page, allPriced ? `${input.currency} ${money(microToString(total))}` : "Not fully priced", cols.valueR, y, 9, bold);
  if (!allPriced) {
    y -= 12;
    right(page, "Lines without a unit cost are priced by Willsgrove; no total is shown until every line has one.", cols.valueR, y, 7.5);
  }

  // --- Footer on every page ------------------------------------------------------------------------------------
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: MARGIN, y: MARGIN + 18 }, end: { x: cols.valueR, y: MARGIN + 18 }, thickness: 0.3, color: RULE });
    p.drawText(fit(regular, input.footer, 7.5, 420), { x: MARGIN, y: MARGIN + 6, size: 7.5, font: regular, color: MUTED });
    const label = `Page ${i + 1} of ${pages.length}`;
    p.drawText(label, { x: cols.valueR - regular.widthOfTextAtSize(label, 7.5), y: MARGIN + 6, size: 7.5, font: regular, color: MUTED });
  });

  return doc.save();
}

/** A filename-safe name for the standard PDF. */
export function standardPoFileName(poNumber: string, customerName: string): string {
  const clean = (s: string) => s.replace(/[^A-Za-z0-9 _.-]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  return `PO ${clean(poNumber) || "order"} - ${clean(customerName) || "customer"} (standard).pdf`;
}
