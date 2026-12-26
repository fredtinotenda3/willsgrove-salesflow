import { emptyReading, invoiceReadingSchema, type InvoiceReading, type InvoiceReadingLine } from "./reading";

/**
 * Milestone 59 -- reads Willsgrove's own SAP Business One invoices straight from the PDF's text layer: exact, instant
 * and with no AI provider. One PDF may hold many invoices (a route's print run) and an invoice may run over several
 * pages; pages are grouped by the printed invoice Number.
 *
 * Deliberately strict: if any page is not recognisably this layout, or any row in a line table cannot be read, the
 * whole file is reported as not readable this way (null) and the caller falls back to the ordinary reader. A partial
 * invoice is never produced. The result still goes through the same checks and the same human verification.
 */
export type TextInvoice = { reading: InvoiceReading; /** 0-based page indexes of this invoice. */ pages: number[] };

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const money = (s: string) => s.replace(/,/g, "");
const NUMBER = String.raw`-?[\d,]+(?:\.\d+)?`;
// Line, Item, Description, Quantity, Unit (SAP leaves it blank for some items), Price, Discount, VAT, Total
const ROW = new RegExp(String.raw`^\s*(\d{1,4})\s+([A-Za-z0-9-]{3,20})\s+(.*?)\s+(${NUMBER})\s+(?:([A-Za-z]{1,6})\s+)?(${NUMBER})\s+(${NUMBER})\s+(${NUMBER})\s+(${NUMBER})\s*$`);

function field(lines: readonly string[], label: RegExp): string | null {
  for (const l of lines) {
    const m = label.exec(l);
    if (m) return clean(m[1] ?? "") || null;
  }
  return null;
}

type Page = { number: string; header: Partial<InvoiceReading>; rows: InvoiceReadingLine[] };

function readPage(lines: readonly string[]): Page | null {
  const title = lines.map((l) => /(FISCAL TAX INVOICE|TAX INVOICE|CREDIT NOTE)\s*$/.exec(l)?.[1]).find(Boolean);
  const number = field(lines, /\bNumber\s*:\s*(\S+)/);
  const tableStart = lines.findIndex((l) => /^\s*Line\s+Item\s+Description\s+Quantity\s+Unit\s+Price\s+Discount\s+VAT\s+Total\s*$/.test(l));
  const tableEnd = lines.findIndex((l, i) => i > tableStart && /Received in Good Order/.test(l));
  if (!title || !number || tableStart < 0 || tableEnd < 0) return null;

  const rows: InvoiceReadingLine[] = [];
  for (const l of lines.slice(tableStart + 1, tableEnd)) {
    if (!l.trim()) continue;
    const m = ROW.exec(l);
    if (!m) return null; // never drop a row silently
    rows.push({
      lineNumber: Number(m[1]),
      itemCode: m[2]!,
      description: clean(m[3]!),
      quantity: money(m[4]!),
      unit: m[5]?.toUpperCase() ?? null,
      unitPrice: money(m[6]!),
      discount: money(m[7]!),
      vat: money(m[8]!),
      lineTotal: money(m[9]!),
      confidence: 1,
    });
  }

  // Address: what is printed between the customer's name and the customer's contact fields.
  const nameAt = lines.findIndex((l) => /Customer Name\s*:/.test(l));
  const address: string[] = [];
  for (let i = nameAt + 1; nameAt >= 0 && i < tableStart; i++) {
    if (/Customer (Email|Phone|TIN|VAT)/.test(lines[i]!)) break;
    const part = clean(lines[i]!);
    if (part) address.push(part);
  }

  // Totals box: amounts are printed with the currency code.
  const box = (label: string) => {
    for (const l of lines.slice(tableEnd)) {
      const m = new RegExp(String.raw`${label}\s+(USD|ZWG|ZiG)\s+(${NUMBER})\s*$`, "i").exec(l);
      if (m) return { currency: m[1]!.toUpperCase() === "USD" ? "USD" : "ZWG", value: money(m[2]!) };
    }
    return null;
  };
  const subTotal = box("Sub Total");
  const discount = box("Discount");
  const vat = box("VAT Total");
  const total = box("(?<!Sub )(?<!VAT )Total");
  const codeAt = lines.findIndex((l) => /Verification code/.test(l));
  const code = codeAt >= 0 ? clean(lines[codeAt + 1] ?? "") : "";

  return {
    number,
    header: {
      documentType: title === "CREDIT NOTE" ? "CREDIT_NOTE" : title === "TAX INVOICE" ? "TAX_INVOICE" : "FISCAL_TAX_INVOICE",
      invoiceNumber: number,
      invoiceDate: field(lines, /\bDate\s*:\s*(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})/),
      reference: field(lines, /\bReference\s*:(.*)$/),
      vendorInvoiceNumber: field(lines, /\bVendor Inv#\s*:(.*)$/),
      customerCode: field(lines, /Customer Code\s*:\s*(\S+)/),
      customerName: field(lines, /Customer Name\s*:(.*)$/),
      customerAddress: address.join(", ").slice(0, 500) || null,
      currency: total?.currency ?? null,
      subTotal: subTotal?.value ?? null,
      discountTotal: discount?.value ?? null,
      vatTotal: vat?.value ?? null,
      total: total?.value ?? null,
      fiscalVerificationCode: /^[A-F0-9]{4}(-[A-F0-9]{4}){3}$/i.test(code) ? code.toUpperCase() : null,
    },
    rows,
  };
}

/** `pages` is the extractor's lines per page. Null when the file is not entirely this layout. */
export function parseSapInvoicePages(pages: readonly (readonly string[])[]): TextInvoice[] | null {
  const byNumber = new Map<string, TextInvoice>();
  for (const [index, lines] of pages.entries()) {
    const page = readPage(lines);
    if (!page) return null;
    const found = byNumber.get(page.number);
    if (!found) {
      byNumber.set(page.number, { reading: { ...emptyReading(), ...page.header, lines: page.rows, warnings: [] }, pages: [index] });
      continue;
    }
    const r = found.reading;
    // A continuation page repeats the header and totals; a disagreement means two documents share a number.
    if (r.customerCode !== page.header.customerCode || r.total !== page.header.total) return null;
    r.lines.push(...page.rows);
    found.pages.push(index);
  }
  const out = [...byNumber.values()];
  for (const t of out) {
    t.reading.pageCount = t.pages.length;
    if (t.reading.lines.length === 0 || !invoiceReadingSchema.safeParse(t.reading).success) return null;
  }
  return out.length > 0 ? out : null;
}
