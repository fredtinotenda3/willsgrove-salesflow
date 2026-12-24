import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { invoiceReadingModelSchema, normaliseModelReading, type InvoiceReading } from "./reading";

/**
 * Milestone 50 -- reads an SAP invoice document (a scanned or saved PDF, or a photo) into an InvoiceReading.
 * Uses the same Anthropic set-up as PO intake (ANTHROPIC_API_KEY, ANTHROPIC_MODEL, EXTRACTION_PROVIDER=mock to
 * switch it off). Without a key it reports "not configured" and the person types the invoice in on the verify
 * screen -- nothing is ever made up to fill the gap.
 *
 * The reading is only a proposal: lib/invoice-documents/checks.ts checks it arithmetically and a person verifies it
 * before anything counts.
 */
const DEFAULT_MODEL = "claude-sonnet-5-5";

const INSTRUCTIONS = `You read SAP Business One sales invoices issued by Willsgrove Farm Enterprises (the supplier) to its customers. The document is usually a scanned "FISCAL TAX INVOICE".

Rules:
- Copy values exactly as printed. Never compute, estimate or fill in a value that is not printed; use null instead.
- Amounts: digits and a decimal point only, no thousands separators or currency symbols (e.g. "1634.70").
- The header "Number" is invoiceNumber. "Reference" is reference (the customer's PO reference). "Vendor Inv#" is vendorInvoiceNumber. "Customer Code", "Customer Name" and the address lines under the name are the customer fields. Willsgrove itself is never the customer.
- Lines: one entry per printed line with columns Line, Item (the SAP item code, keep leading zeros, e.g. "0618"), Description, Quantity, Unit, Price, Discount, VAT, Total. Put each column in its own field. Do not merge or split lines.
- Totals (Sub Total, Discount, VAT Total, Total) and the currency come from the totals box. Multi-page invoices repeat the header and the totals on every page: return ONE set of totals and every line once.
- fiscalVerificationCode is the "Verification code" printed next to the QR code, exactly as printed.
- documentType: FISCAL_TAX_INVOICE or TAX_INVOICE for a sales invoice, CREDIT_NOTE for a credit note, OTHER for anything else.
- confidence per line (0 to 1): how sure you are that every value on that line is read correctly. Add a warning for anything faint, cut off, handwritten over, or otherwise uncertain.`;

export type ReadOutcome =
  | { ok: true; reading: InvoiceReading; provider: "ANTHROPIC"; model: string; ms: number }
  | { ok: false; provider: "ANTHROPIC" | "NONE"; error: string; ms: number };

export function invoiceReaderConfigured(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY) && process.env.EXTRACTION_PROVIDER !== "mock";
}

export async function readInvoiceDocument(file: Buffer, mimeType: string): Promise<ReadOutcome> {
  const started = Date.now();
  if (!invoiceReaderConfigured()) {
    return { ok: false, provider: "NONE", error: "Automatic reading is not set up (no ANTHROPIC_API_KEY). Type the invoice in from the document.", ms: 0 };
  }
  const model = process.env.ANTHROPIC_MODEL || DEFAULT_MODEL;
  const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY!, maxRetries: 2, timeout: 90_000 });
  const data = file.toString("base64");
  const content: Anthropic.Messages.MessageParam["content"] =
    mimeType === "application/pdf"
      ? [{ type: "document", source: { type: "base64", media_type: "application/pdf", data } }, { type: "text", text: "Read this SAP invoice." }]
      : [{ type: "image", source: { type: "base64", media_type: mimeType === "image/png" ? "image/png" : "image/jpeg", data } }, { type: "text", text: "Read this SAP invoice." }];
  try {
    const message = await client.messages.parse({
      model,
      max_tokens: 8192,
      system: INSTRUCTIONS,
      messages: [{ role: "user", content }],
      output_config: { format: zodOutputFormat(invoiceReadingModelSchema) },
    });
    if (!message.parsed_output) return { ok: false, provider: "ANTHROPIC", error: "The reader did not return a structured answer.", ms: Date.now() - started };
    return { ok: true, reading: normaliseModelReading(message.parsed_output), provider: "ANTHROPIC", model: message.model ?? model, ms: Date.now() - started };
  } catch (error) {
    return { ok: false, provider: "ANTHROPIC", error: error instanceof Error ? error.message.slice(0, 500) : "Unknown reading error.", ms: Date.now() - started };
  }
}
