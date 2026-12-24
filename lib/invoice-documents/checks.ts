import type { InvoiceReading } from "./reading";

/**
 * Milestone 50 -- the automatic checks on an SAP invoice reading. Pure and client-safe: the verify screen shows
 * them live as the person edits, and the server runs them again on verify (it never trusts the client's verdict).
 *
 * How SAP's fiscal tax invoices are built (worked out from a real one, HRE666661):
 *   - the Total column is the line total INCLUDING VAT (gross);
 *   - the VAT column is the line's VAT; the Discount column is a line discount amount;
 *   - so the line's net (what revenue counts) = Total - VAT; Price is a rounded ex-VAT unit price, so
 *     Quantity x Price only approximates the net (20 x 0.91 = 18.20 against a real net of 18.18);
 *   - Sub Total = sum of nets, Sub Total + VAT - Discount = Total, and the totals repeat on every page.
 *
 * Three kinds of result:
 *   blocking   -- cannot be saved until fixed (a missing invoice number, a line without an item code ...);
 *   mismatches -- the numbers disagree; saving needs the person to confirm the document really prints them so,
 *                 with a note (a scan misread is the usual cause, so it is never silently accepted);
 *   notes      -- worth a look, never blocking (low reading confidence, what the reader flagged).
 */
export type CheckIssue = { code: string; message: string; line?: number };
export type InvoiceChecks = { blocking: CheckIssue[]; mismatches: CheckIssue[]; notes: CheckIssue[] };

export type LineMoney = { net: string; tax: string; gross: string };
export type ComputedMoney = { lines: (LineMoney | null)[]; net: string | null; tax: string | null; gross: string | null };

const SCALE = BigInt(10000);
export const SUPPORTED_CURRENCIES = ["USD", "ZWG"] as const;

/** Exact decimal as an integer scaled by 10^4 (signed); null when not a plain decimal. */
export function toScaled(v: string | null | undefined): bigint | null {
  if (v === null || v === undefined) return null;
  const t = v.trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(t);
  if (!m) return null;
  const frac = (m[3] ?? "").slice(0, 4).padEnd(4, "0");
  const n = BigInt(m[2]!) * SCALE + BigInt(frac);
  return m[1] === "-" ? -n : n;
}

export function fromScaled(n: bigint, dp = 2): string {
  const neg = n < BigInt(0);
  const a = neg ? -n : n;
  const whole = a / SCALE;
  const frac = (a % SCALE).toString().padStart(4, "0").slice(0, dp);
  return `${neg ? "-" : ""}${whole}${dp > 0 ? `.${frac}` : ""}`;
}

const abs = (n: bigint) => (n < BigInt(0) ? -n : n);
const CENT = BigInt(100); // 0.01 at scale 10^4
const TOTAL_TOLERANCE = CENT; // one cent of rounding between printed totals

/** dd/mm/yyyy, dd.mm.yyyy, dd-mm-yyyy or yyyy-mm-dd -> yyyy-mm-dd; impossible dates -> null. */
export function parseInvoiceDate(raw: string | null): string | null {
  if (!raw) return null;
  const t = raw.trim();
  let y: number, mo: number, d: number;
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(t);
  if (m) {
    d = Number(m[1]);
    mo = Number(m[2]);
    y = Number(m[3]);
  } else if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t))) {
    y = Number(m[1]);
    mo = Number(m[2]);
    d = Number(m[3]);
  } else return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d || y < 2000 || y > 2100) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Net, VAT and gross per line and in total, from the printed columns (gross = Total, net = Total - VAT). */
export function computeMoney(r: InvoiceReading): ComputedMoney {
  let net = BigInt(0);
  let tax = BigInt(0);
  let gross = BigInt(0);
  let complete = r.lines.length > 0;
  const lines = r.lines.map((l) => {
    const g = toScaled(l.lineTotal);
    if (g === null) {
      complete = false;
      return null;
    }
    const v = toScaled(l.vat) ?? BigInt(0);
    const n = g - v;
    net += n;
    tax += v;
    gross += g;
    return { net: fromScaled(n, 4), tax: fromScaled(v, 4), gross: fromScaled(g, 4) };
  });
  return complete ? { lines, net: fromScaled(net, 4), tax: fromScaled(tax, 4), gross: fromScaled(gross, 4) } : { lines, net: null, tax: null, gross: null };
}

export function checkReading(r: InvoiceReading): InvoiceChecks {
  const blocking: CheckIssue[] = [];
  const mismatches: CheckIssue[] = [];
  const notes: CheckIssue[] = [];

  if (r.documentType === "OTHER") blocking.push({ code: "not-invoice", message: "This is not an SAP sales invoice." });
  if (r.documentType === "CREDIT_NOTE") blocking.push({ code: "credit-note", message: "This is a credit note. Record credit notes under Returns and credits; they are not added as invoices." });
  if (!r.invoiceNumber) blocking.push({ code: "number", message: "Invoice number is missing." });
  if (!parseInvoiceDate(r.invoiceDate)) blocking.push({ code: "date", message: "Invoice date is missing or not a real date (expected dd/mm/yyyy)." });
  if (!r.customerCode) blocking.push({ code: "customer-code", message: "Customer code is missing: it is how the invoice is tied to the right branch." });
  if (!r.currency || !(SUPPORTED_CURRENCIES as readonly string[]).includes(r.currency)) blocking.push({ code: "currency", message: "Currency must be USD or ZWG." });
  if (toScaled(r.total) === null) blocking.push({ code: "total", message: "Document total is missing." });
  if (r.lines.length === 0) blocking.push({ code: "no-lines", message: "No invoice lines." });

  r.lines.forEach((l, i) => {
    const n = l.lineNumber ?? i + 1;
    if (!l.itemCode) blocking.push({ code: "line-item", line: n, message: `Line ${n}: item code is missing.` });
    const q = toScaled(l.quantity);
    if (q === null || q <= BigInt(0)) blocking.push({ code: "line-qty", line: n, message: `Line ${n}: quantity is missing or not above zero.` });
    const g = toScaled(l.lineTotal);
    if (g === null) blocking.push({ code: "line-total", line: n, message: `Line ${n}: line total is missing.` });
    const v = toScaled(l.vat) ?? BigInt(0);
    const disc = toScaled(l.discount) ?? BigInt(0);
    if (disc !== BigInt(0)) {
      mismatches.push({ code: "line-discount", line: n, message: `Line ${n}: has a discount of ${l.discount}. Confirm the line total already includes it.` });
    }
    const p = toScaled(l.unitPrice);
    if (q !== null && q > BigInt(0) && g !== null && p !== null && disc === BigInt(0)) {
      const approx = (q * p) / SCALE;
      const net = g - v;
      // Price is rounded to the cent, so allow half a cent per unit plus a cent.
      const tol = (q * BigInt(50)) / SCALE + CENT;
      if (abs(approx - net) > tol) {
        mismatches.push({ code: "line-arith", line: n, message: `Line ${n}: ${l.quantity} x ${l.unitPrice} = ${fromScaled(approx)}, but total less VAT is ${fromScaled(net)}.` });
      }
    }
    if (l.confidence !== null && l.confidence < 0.8) notes.push({ code: "low-confidence", line: n, message: `Line ${n}: read with low confidence -- check it against the document.` });
  });

  const money = computeMoney(r);
  const total = toScaled(r.total);
  const vatTotal = toScaled(r.vatTotal);
  const subTotal = toScaled(r.subTotal);
  const discTotal = toScaled(r.discountTotal) ?? BigInt(0);
  if (money.gross !== null && total !== null && abs(toScaled(money.gross)! - total) > TOTAL_TOLERANCE) {
    mismatches.push({ code: "sum-total", message: `Line totals add up to ${fromScaled(toScaled(money.gross)!)}, but the document total is ${fromScaled(total)}. A line may be missing or misread.` });
  }
  if (money.tax !== null && vatTotal !== null && abs(toScaled(money.tax)! - vatTotal) > TOTAL_TOLERANCE) {
    mismatches.push({ code: "sum-vat", message: `Line VAT adds up to ${fromScaled(toScaled(money.tax)!)}, but the VAT total is ${fromScaled(vatTotal)}.` });
  }
  if (subTotal !== null && vatTotal !== null && total !== null && abs(subTotal + vatTotal - discTotal - total) > TOTAL_TOLERANCE) {
    mismatches.push({ code: "sum-header", message: `Sub total ${fromScaled(subTotal)} + VAT ${fromScaled(vatTotal)} - discount ${fromScaled(discTotal)} does not equal the total ${fromScaled(total)}.` });
  }
  if (discTotal !== BigInt(0)) mismatches.push({ code: "doc-discount", message: `The document has a discount of ${r.discountTotal}. Confirm how it applies before saving.` });

  const numbers = r.lines.map((l) => l.lineNumber).filter((x): x is number => x !== null);
  if (new Set(numbers).size !== numbers.length) mismatches.push({ code: "dup-lines", message: "Some line numbers appear twice: a page may have been read twice." });

  for (const w of r.warnings) notes.push({ code: "reader", message: w });
  return { blocking, mismatches, notes };
}
