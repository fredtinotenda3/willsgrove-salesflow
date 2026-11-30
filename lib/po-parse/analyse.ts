/**
 * One entry point for every way an order can arrive:
 *   pasted text (email / WhatsApp)  -> free-text or table parser, no AI needed
 *   PDF with a text layer           -> PDF reader + table parser, no AI needed
 *   CSV / XLSX                      -> existing deterministic parsers
 *   photo / scan / handwritten      -> vision model (needs ANTHROPIC_API_KEY)
 *
 * The result is provider-independent (ParseOutput) so the matching and the
 * form do not care how the lines were read.
 */
import "server-only";
import { extractPdfText } from "@/lib/po-parse/pdf-text";
import { parseTable } from "@/lib/po-parse/table-parser";
import { parseFreeText } from "@/lib/po-parse/text-parser";
import { extractHeader } from "@/lib/po-parse/header";
import { emptyHeader, type ParseOutput, type ParsedLine } from "@/lib/po-parse/types";
import { canonicalUnit, parsePackSize } from "@/lib/po-parse/units";
import { sniffContentType } from "@/lib/storage/content-sniff";
import { createAnthropicProvider } from "@/lib/extraction/providers/anthropic";
import { parseCustomerPoCsv } from "@/lib/extraction/deterministic/csv";
import { parseCustomerPoExcel } from "@/lib/extraction/deterministic/excel";
import { parseCsv, readWorkbookAsText, renderGrid } from "@/lib/po-parse/spreadsheet";
import type { ExtractionResult } from "@/lib/extraction/schema";

export type AnalyseInput = { text?: string; file?: { buffer: Buffer; name: string; claimedMime: string } };

export type AnalyseFailure = {
  ok: false;
  code: "EMPTY" | "NEEDS_VISION_KEY" | "ENCRYPTED_PDF" | "UNREADABLE" | "NO_LINES" | "VISION_FAILED" | "UNSUPPORTED";
  message: string;
};
export type AnalyseSuccess = { ok: true; output: ParseOutput; source: "text" | "pdf-text" | "spreadsheet" | "vision" };
export type AnalyseResult = AnalyseSuccess | AnalyseFailure;

function fromExtraction(result: ExtractionResult): ParseOutput {
  const names: string[] = [];
  const h = result.header;
  const combined = [h.customerNameRaw, h.storeOrBranchRaw].filter(Boolean).join(" ").trim();
  for (const n of [combined, h.customerNameRaw, h.storeOrBranchRaw]) if (n && !names.some((x) => x.toLowerCase() === n.toLowerCase())) names.push(n);
  const notes: string[] = [];
  if (result.classification === "UNRELATED") notes.push("This document does not look like a customer order.");
  if (result.classification === "PRICE_LIST") notes.push("This looks like a price list, not an order.");
  if (result.classification === "DELIVERY_NOTE") notes.push("This looks like a delivery note, not an order.");

  const lines: ParsedLine[] = result.lines.map((l, i) => {
    const pack = parsePackSize(l.originalDescription);
    return {
      lineNumber: i + 1,
      rawText: l.originalDescription,
      description: l.originalDescription,
      quantity: l.extractedQuantity,
      unit: canonicalUnit(l.extractedUnit) ?? (l.extractedUnit ? l.extractedUnit.toUpperCase().slice(0, 20) : null),
      packSize: pack ? pack.label : null,
      measureOnly: false,
      unitPrice: l.customerProvidedUnitPrice,
      customerItemCode: null,
      confidence: l.confidence ?? 0.7,
      warnings: l.warnings,
    };
  });
  return {
    mode: "table",
    header: {
      ...emptyHeader(),
      customerNameCandidates: names,
      poNumber: h.customerPoNumber,
      orderDate: h.poDate,
      requestedDeliveryDate: h.requestedDeliveryDate,
      deliveryAddress: h.deliveryAddressRaw,
      currency: h.currencyRaw,
    },
    lines,
    notes,
  };
}

function parseLayoutText(lines: string[]): ParseOutput | null {
  const header = extractHeader(lines);
  const table = parseTable(lines);
  if (table) return { mode: "table", header, lines: table.lines, notes: [] };

  // No table header: free text. Skip the header block lines that were already understood.
  const free = parseFreeText(lines.join("\n"));
  if (free.lines.length === 0) return null;
  return { mode: "text", header, lines: free.lines, notes: [] };
}

function pickBestSheet(outputs: Array<ParseOutput | null>): ParseOutput | null {
  let best: ParseOutput | null = null;
  for (const o of outputs) {
    if (!o) continue;
    // A real table beats loose text; then more lines win.
    const score = (x: ParseOutput) => (x.mode === "table" ? 10_000 : 0) + x.lines.length;
    if (!best || score(o) > score(best)) best = o;
  }
  return best;
}

/** Old binary Excel / OLE2 compound file (.xls). */
function isLegacyExcel(buffer: Buffer): boolean {
  return buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
}

async function viaVision(buffer: Buffer, kind: "pdf" | "jpeg" | "png", name: string): Promise<AnalyseResult> {
  const provider = createAnthropicProvider();
  if (!provider || process.env.EXTRACTION_PROVIDER === "mock") {
    return {
      ok: false,
      code: "NEEDS_VISION_KEY",
      message:
        kind === "pdf"
          ? "This PDF is a scan (it has no readable text) so it has to be read as an image. Set ANTHROPIC_API_KEY on the server to enable that, or enter the lines manually."
          : "Reading photos and handwritten forms needs an image-reading model. Set ANTHROPIC_API_KEY on the server to enable it, or paste the order text / upload the PDF instead.",
    };
  }
  const base64Data = buffer.toString("base64");
  const outcome = await provider.extract(
    kind === "pdf"
      ? { kind: "document", mimeType: "application/pdf", base64Data, fileName: name }
      : { kind: "image", mimeType: kind === "png" ? "image/png" : "image/jpeg", base64Data, fileName: name }
  );
  if (!outcome.ok) return { ok: false, code: "VISION_FAILED", message: `The document could not be read automatically (${outcome.errorMessage}). Enter the lines manually.` };
  const output = fromExtraction(outcome.result);
  if (output.lines.length === 0) return { ok: false, code: "NO_LINES", message: output.notes[0] ?? "No order lines were found in this document." };
  return { ok: true, output, source: "vision" };
}

/**
 * Staff often save a customer's PO under the branch name ("CHISIPITE.pdf")
 * when the PO itself only names the group ("OK Zimbabwe") and leaves
 * Ship-to blank. Such a file name is offered as one more customer hint,
 * after everything read from the document. Generic names ("PO 123",
 * "scan_0042", "Purchase Order") are ignored.
 */
export function customerHintFromFileName(name: string): string | null {
  const stem = name.replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();
  if (stem.length < 3 || stem.length > 60) return null;
  const words = stem.split(" ").filter((w) => !/\d/.test(w));
  const generic = /^(po|p\.?o|purchase|order|orders|document|doc|scan|scanned|img|image|photo|file|copy|invoice|new|final|test|pdf|print|attachment|untitled|wa|whatsapp|from|to|for|the|and|of|ok)$/i;
  const meaningful = words.filter((w) => w.length >= 3 && !generic.test(w));
  if (meaningful.length === 0) return null;
  return meaningful.join(" ");
}

function withFileNameHint(output: ParseOutput, fileName: string): ParseOutput {
  const hint = customerHintFromFileName(fileName);
  if (!hint) return output;
  const names = output.header.customerNameCandidates;
  if (names.some((n) => n.toLowerCase().includes(hint.toLowerCase()))) return output;
  // With no Deliver-To / Ship-to block, the document's own names are only the
  // group letterhead ("OK Zimbabwe"); the branch in the file name is more
  // specific, so it is tried first. Otherwise it is the last resort.
  const ordered = output.header.deliveryAddress ? [...names, hint] : [hint, ...names];
  return { ...output, header: { ...output.header, customerNameCandidates: ordered } };
}

export async function analysePo(input: AnalyseInput): Promise<AnalyseResult> {
  const result = await analysePoInner(input);
  if (result.ok && input.file) return { ...result, output: withFileNameHint(result.output, input.file.name) };
  return result;
}

async function analysePoInner(input: AnalyseInput): Promise<AnalyseResult> {
  const text = input.text?.trim() ?? "";
  const file = input.file;

  if (file) {
    const kind = sniffContentType(file.buffer);
    const lowerName = file.name.toLowerCase();

    if (kind === "pdf") {
      const pdf = extractPdfText(file.buffer);
      if (!pdf.ok) {
        if (pdf.reason === "encrypted") return { ok: false, code: "ENCRYPTED_PDF", message: "This PDF is password-protected. Remove the protection (or print it to a new PDF) and upload it again." };
        if (pdf.reason === "unreadable") return viaVision(file.buffer, "pdf", file.name);
        return { ok: false, code: "UNREADABLE", message: pdf.message };
      }
      if (pdf.charCount >= 40) {
        const parsed = parseLayoutText(pdf.pages.flat());
        if (parsed) return { ok: true, output: parsed, source: "pdf-text" };
      }
      return viaVision(file.buffer, "pdf", file.name);
    }

    if (kind === "jpeg" || kind === "png") return viaVision(file.buffer, kind, file.name);

    if (kind === "zip-based" && /\.xlsx$/.test(lowerName)) {
      const book = await readWorkbookAsText(file.buffer);
      if (!book.ok) return { ok: false, code: "UNREADABLE", message: book.message };
      // Read every visible sheet the same way as a PDF; keep the one with the most order lines.
      const best = pickBestSheet(book.sheets.map((sheet) => parseLayoutText(sheet.lines)));
      if (best) return { ok: true, output: best, source: "spreadsheet" };
      // Last resort: the strict "header in row 1" reader.
      const strict = await parseCustomerPoExcel(file.buffer);
      if (strict.ok) {
        const output = fromExtraction(strict.result);
        if (output.lines.length > 0) return { ok: true, output, source: "spreadsheet" };
      }
      return { ok: false, code: "NO_LINES", message: "No order lines were found in this spreadsheet. It needs a header row with at least a description and a quantity column." };
    }

    if (isLegacyExcel(file.buffer) || /\.(xls|ods|numbers)$/.test(lowerName)) {
      return { ok: false, code: "UNSUPPORTED", message: "This is an old-format (.xls) or non-Excel spreadsheet. Open it and use Save As > Excel Workbook (.xlsx), then upload that file." };
    }

    if (kind === "text") {
      const content = file.buffer.toString("utf-8");
      if (/\.(csv|tsv)$/.test(lowerName)) {
        const viaLayout = parseLayoutText(renderGrid(parseCsv(content.replace(/^\uFEFF/, ""))));
        if (viaLayout) return { ok: true, output: viaLayout, source: "spreadsheet" };
        const parsed = parseCustomerPoCsv(content);
        if (parsed.ok) {
          const output = fromExtraction(parsed.result);
          if (output.lines.length > 0) return { ok: true, output, source: "spreadsheet" };
        }
      }
      const parsed = parseLayoutText(content.split(/\r?\n/));
      return parsed ? { ok: true, output: parsed, source: "text" } : { ok: false, code: "NO_LINES", message: "No order lines were recognised in this file." };
    }

    return { ok: false, code: "UNSUPPORTED", message: "Unsupported file type. Upload a PDF, image (JPG/PNG), Excel (.xlsx), CSV or text file." };
  }

  if (text === "") return { ok: false, code: "EMPTY", message: "Paste the order text or attach a file first." };
  const parsed = parseLayoutText(text.split(/\r?\n/));
  if (!parsed) return { ok: false, code: "NO_LINES", message: "No order lines could be recognised in this text. Expected something like \"tomatoes 5kg\" or \"onions x 3\", one item per line." };
  return { ok: true, output: parsed, source: "text" };
}
