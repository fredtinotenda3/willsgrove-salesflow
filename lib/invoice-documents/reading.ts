import { z } from "zod";

/**
 * Milestone 50 -- what is read from an SAP invoice document, as structured data. The same shape is produced by the
 * AI reader (lib/invoice-documents/read.ts), edited on the verify screen, and sent back on verify, so one schema
 * covers all three. Client-safe (zod only).
 *
 * Every amount is a STRING exactly as printed (no thousands separators), never a float: money is checked and stored
 * as exact decimals. A value that is not printed is null -- never computed, never guessed.
 */
const amount = z
  .string()
  .trim()
  .regex(/^-?\d+(\.\d+)?$/, "must be a number like 1634.70")
  .nullable();

export const invoiceReadingLineSchema = z.object({
  lineNumber: z.number().int().nullable(),
  itemCode: z.string().trim().max(50).nullable(),
  description: z.string().trim().max(300).nullable(),
  quantity: amount,
  unit: z.string().trim().max(20).nullable(),
  /** The Price column as printed (on SAP fiscal invoices: ex-VAT, rounded to cents). */
  unitPrice: amount,
  /** The Discount column as printed (an amount). */
  discount: amount,
  /** The VAT column as printed (an amount). */
  vat: amount,
  /** The Total column as printed (on SAP fiscal invoices: including VAT). */
  lineTotal: amount,
  /** 0..1, how sure the reader is of this line. */
  confidence: z.number().min(0).max(1).nullable(),
});

export const invoiceReadingSchema = z.object({
  /** FISCAL_TAX_INVOICE, TAX_INVOICE, CREDIT_NOTE, or OTHER for anything that is not a sales invoice. */
  documentType: z.enum(["FISCAL_TAX_INVOICE", "TAX_INVOICE", "CREDIT_NOTE", "OTHER"]),
  invoiceNumber: z.string().trim().max(50).nullable(),
  /** As printed, e.g. 22/12/2026. */
  invoiceDate: z.string().trim().max(30).nullable(),
  /** The "Reference" field: the customer PO reference captured on the order. */
  reference: z.string().trim().max(100).nullable(),
  vendorInvoiceNumber: z.string().trim().max(100).nullable(),
  customerCode: z.string().trim().max(50).nullable(),
  customerName: z.string().trim().max(200).nullable(),
  customerAddress: z.string().trim().max(500).nullable(),
  /** ISO code as printed: USD or ZWG (ZiG). */
  currency: z.string().trim().max(10).nullable(),
  subTotal: amount,
  discountTotal: amount,
  vatTotal: amount,
  total: amount,
  fiscalVerificationCode: z.string().trim().max(100).nullable(),
  pageCount: z.number().int().min(1).max(50).nullable(),
  lines: z.array(invoiceReadingLineSchema).max(500),
  /** Anything a person should look at (faint print, a cut-off line, a total printed on several pages). */
  warnings: z.array(z.string().max(300)).max(30),
});

export type InvoiceReading = z.infer<typeof invoiceReadingSchema>;
export type InvoiceReadingLine = z.infer<typeof invoiceReadingLineSchema>;

/** An empty reading, for typing an invoice by hand when it could not be read. */
export function emptyReading(): InvoiceReading {
  return {
    documentType: "FISCAL_TAX_INVOICE",
    invoiceNumber: null,
    invoiceDate: null,
    reference: null,
    vendorInvoiceNumber: null,
    customerCode: null,
    customerName: null,
    customerAddress: null,
    currency: null,
    subTotal: null,
    discountTotal: null,
    vatTotal: null,
    total: null,
    fiscalVerificationCode: null,
    pageCount: null,
    lines: [],
    warnings: [],
  };
}

/**
 * The shape asked of the AI reader: the same fields with no patterns or ranges (structured output supports plain
 * types best). Its answer is then normalised and checked against invoiceReadingSchema by normaliseModelReading.
 */
const looseLine = z.object({
  lineNumber: z.number().nullable(),
  itemCode: z.string().nullable(),
  description: z.string().nullable(),
  quantity: z.string().nullable(),
  unit: z.string().nullable(),
  unitPrice: z.string().nullable(),
  discount: z.string().nullable(),
  vat: z.string().nullable(),
  lineTotal: z.string().nullable(),
  confidence: z.number().nullable(),
});
export const invoiceReadingModelSchema = z.object({
  documentType: z.enum(["FISCAL_TAX_INVOICE", "TAX_INVOICE", "CREDIT_NOTE", "OTHER"]),
  invoiceNumber: z.string().nullable(),
  invoiceDate: z.string().nullable(),
  reference: z.string().nullable(),
  vendorInvoiceNumber: z.string().nullable(),
  customerCode: z.string().nullable(),
  customerName: z.string().nullable(),
  customerAddress: z.string().nullable(),
  currency: z.string().nullable(),
  subTotal: z.string().nullable(),
  discountTotal: z.string().nullable(),
  vatTotal: z.string().nullable(),
  total: z.string().nullable(),
  fiscalVerificationCode: z.string().nullable(),
  pageCount: z.number().nullable(),
  lines: z.array(looseLine),
  warnings: z.array(z.string()),
});
export type InvoiceReadingModel = z.infer<typeof invoiceReadingModelSchema>;

/** "1,634.70" -> "1634.70"; "USD 2.82" -> "2.82"; anything that is still not a plain number -> null (and a warning). */
export function cleanAmount(raw: string | null, warn: (m: string) => void, label: string): string | null {
  if (raw === null) return null;
  const t = raw.replace(/[,\s]/g, "").replace(/^(USD|ZWG|ZIG|US\$|\$)/i, "");
  if (t === "") return null;
  if (/^-?\d+(\.\d+)?$/.test(t)) return t;
  warn(`${label}: "${raw}" is not a readable number, left empty.`);
  return null;
}

const clip = (v: string | null, n: number) => (v === null ? null : v.trim().slice(0, n) || null);

/** Normalises the AI answer into a valid InvoiceReading. Never invents a value: unreadable ones become null with a warning. */
export function normaliseModelReading(m: InvoiceReadingModel): InvoiceReading {
  const warnings = m.warnings.map((w) => w.slice(0, 300)).slice(0, 20);
  const warn = (w: string) => {
    if (warnings.length < 30) warnings.push(w.slice(0, 300));
  };
  const reading: InvoiceReading = {
    documentType: m.documentType,
    invoiceNumber: clip(m.invoiceNumber, 50),
    invoiceDate: clip(m.invoiceDate, 30),
    reference: clip(m.reference, 100),
    vendorInvoiceNumber: clip(m.vendorInvoiceNumber, 100),
    customerCode: clip(m.customerCode, 50),
    customerName: clip(m.customerName, 200),
    customerAddress: clip(m.customerAddress, 500),
    currency: clip(m.currency, 10)?.toUpperCase() ?? null,
    subTotal: cleanAmount(m.subTotal, warn, "Sub total"),
    discountTotal: cleanAmount(m.discountTotal, warn, "Discount"),
    vatTotal: cleanAmount(m.vatTotal, warn, "VAT total"),
    total: cleanAmount(m.total, warn, "Total"),
    fiscalVerificationCode: clip(m.fiscalVerificationCode, 100),
    pageCount: m.pageCount !== null && Number.isInteger(m.pageCount) && m.pageCount >= 1 && m.pageCount <= 50 ? m.pageCount : null,
    lines: m.lines.slice(0, 500).map((l, i) => {
      const at = `Line ${l.lineNumber ?? i + 1}`;
      return {
        lineNumber: l.lineNumber !== null && Number.isInteger(l.lineNumber) ? l.lineNumber : null,
        itemCode: clip(l.itemCode, 50),
        description: clip(l.description, 300),
        quantity: cleanAmount(l.quantity, warn, `${at} quantity`),
        unit: clip(l.unit, 20)?.toUpperCase() ?? null,
        unitPrice: cleanAmount(l.unitPrice, warn, `${at} price`),
        discount: cleanAmount(l.discount, warn, `${at} discount`),
        vat: cleanAmount(l.vat, warn, `${at} VAT`),
        lineTotal: cleanAmount(l.lineTotal, warn, `${at} total`),
        confidence: l.confidence !== null && l.confidence >= 0 && l.confidence <= 1 ? l.confidence : null,
      };
    }),
    warnings: [],
  };
  reading.warnings = warnings;
  return invoiceReadingSchema.parse(reading);
}
