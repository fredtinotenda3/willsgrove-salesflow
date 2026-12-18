import { Prisma } from "@prisma/client";
import { compare, describe, priceBasis, unitKind, type Attrs, type BookRow, type ReconciledRow } from "@/lib/pricing/price-book-core";

/**
 * Milestone 33 -- checks existing order lines against the two price books (pure, no database).
 *
 *   Unit Price  <- Selling Prices book ONLY
 *   Unit Cost   <- Buying Costs book ONLY
 * The books are never used for each other, and neither is a fallback for the other.
 *
 * A book value may correct a line only when it is HIGH confidence FOR THAT LINE:
 *   Selling: the book row's name IS the PO wording on the line (the TM price book and TM's purchase orders use the
 *            same names), or the book row was matched with HIGH confidence to the line's product AND its description
 *            is the SAME item as the PO wording; and the book's price basis fits the line's unit.
 *   Buying:  the book row has the line's SAP item code AND its description is the SAME item (same size/pack) as the
 *            PO wording; and its basis fits the line's unit. E.g. "Apples Fuji 1.5Kg" (cost 2.53 per 1.5 kg pack) fits
 *            a PKT line "APPLE FUJI 1.5KG", even though the catalogue product is (wrongly) per KG -- but "Tomatoes 500G"
 *            never fits a "TOMATOES PNT 1KG" line, although both lines point at product 0125.
 * Anything less (a near match, a different size, a basis that does not fit the unit, two book rows disagreeing) is
 * reported for a person and never written. Units are never converted.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export type AuditProduct = { id: string; code: string; name: string; unit: string | null };

export type AuditLineInput = {
  orderLineId: string;
  orderId: string;
  orderReference: string;
  customerName: string;
  lineNumber: number;
  poDescription: string;
  lineUnit: string;
  quantity: string;
  product: AuditProduct | null;
  /** approvedUnitPrice ?? customerUnitPrice -- the price every screen uses. */
  currentPrice: string | null;
  /** The cost frozen on the order line and where it came from (ENTERED, BUYING_COST, PRICE_BOOK). */
  currentCost: string | null;
  currentCostSource: string | null;
  /** The unit cost the trip result uses today (see lib/contribution/line-unit-cost.ts), or null when not costed. */
  costInUse: string | null;
  costInUseFrom: "PRODUCT_COST" | "ORDER_LINE" | null;
  /** Unit prices on matched (not cancelled) SAP invoice lines. */
  invoicedPrices: string[];
};

export type Verdict =
  | "OK" // the line already has the book value
  | "WRONG" // HIGH book value differs: corrected on --apply
  | "MISSING" // the line has no value, HIGH book value available: filled on --apply
  | "INVOICED" // price differs from the book but the customer was invoiced at the line's price: fix in SAP first
  | "NEEDS_PERSON" // a book row is close but not certain for this line
  | "NO_BOOK"; // the book has nothing for this item

export type FieldAudit = {
  verdict: Verdict;
  current: string | null;
  book: string | null;
  /** How the book value was tied to this line. */
  method: "PO_NAME" | "PRODUCT_MATCH" | "SAP_CODE" | null;
  bookRow: number | null;
  bookName: string | null;
  reason: string | null;
};

export type LineAudit = {
  line: AuditLineInput;
  price: FieldAudit;
  cost: FieldAudit;
  flags: string[];
};

export type BookIndex = {
  sellingByName: Map<string, BookRow[]>;
  sellingByProduct: Map<string, ReconciledRow[]>;
  buyingByCode: Map<string, BookRow[]>;
};

/** Lower-case words, punctuation dropped: how a PO line and a book name are compared for "the same wording". */
export function wordingKey(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const codeKey = (v: string | null | undefined) => (v ?? "").trim().toUpperCase();
const usable = (r: BookRow) => r.price !== null && (r.status === "VALID" || r.status === "DUPLICATE_SAME_PRICE" || r.status === "DUPLICATE_CONFLICT");

export function buildBookIndex(selling: readonly ReconciledRow[], buying: readonly BookRow[]): BookIndex {
  const sellingByName = new Map<string, BookRow[]>();
  const sellingByProduct = new Map<string, ReconciledRow[]>();
  const buyingByCode = new Map<string, BookRow[]>();
  for (const r of selling) {
    if (!usable(r)) continue;
    const k = wordingKey(r.name);
    if (k) sellingByName.set(k, [...(sellingByName.get(k) ?? []), r]);
    if (r.outcome === "APPLY" && r.match?.confidence === "HIGH") {
      for (const p of [r.match.product, ...r.match.equivalents]) if (p) sellingByProduct.set(p.id, [...(sellingByProduct.get(p.id) ?? []), r]);
    }
  }
  for (const r of buying) {
    if (!usable(r)) continue;
    const k = codeKey(r.code);
    if (k) buyingByCode.set(k, [...(buyingByCode.get(k) ?? []), r]);
  }
  return { sellingByName, sellingByProduct, buyingByCode };
}

const sameMoney = (a: string, b: string) => D(a).minus(D(b)).abs().lessThan("0.00005");
const fixed4 = (v: string) => D(v).toFixed(4);

/**
 * Does a book figure, described by `book`, fit an order line sold per `lineUnit`? Units are never converted.
 * UNSTATED (the wording gives no basis): the figure is in the product's own unit, so the line must be in it too.
 */
export function bookFitsLine(book: Attrs, lineUnit: string, productUnit: string | null): { ok: true } | { ok: false; reason: string } {
  const basis = priceBasis(book);
  const line = unitKind(lineUnit);
  if (basis === "KG") return line === "KG" ? { ok: true } : { ok: false, reason: `the book figure is per kg, the line is per ${lineUnit}` };
  if (basis === "BOX") return line === "BOX" ? { ok: true } : { ok: false, reason: `the book figure is per box/case, the line is per ${lineUnit}` };
  if (basis === "PACK") {
    if (line === "PACK") return { ok: true };
    if (line === "KG" && book.size === "1000G") return { ok: true };
    return { ok: false, reason: `the book figure is per ${book.size ? "pack" : "item"}, the line is per ${lineUnit}` };
  }
  if (!productUnit) return { ok: false, reason: "the book wording does not say what the figure is per, and the product has no unit" };
  return unitKind(productUnit) === line ? { ok: true } : { ok: false, reason: `the book wording does not say what the figure is per (the product's unit is ${productUnit}), the line is per ${lineUnit}` };
}

function distinctPrices(rows: readonly BookRow[]): string[] {
  return [...new Set(rows.map((r) => fixed4(r.price!)))];
}

function none(current: string | null, verdict: Verdict, reason: string | null, extra: Partial<FieldAudit> = {}): FieldAudit {
  return { verdict, current, book: null, method: null, bookRow: null, bookName: null, reason, ...extra };
}

function decide(current: string | null, row: BookRow, method: FieldAudit["method"], reasonWhenWrong: string | null = null): FieldAudit {
  const book = fixed4(row.price!);
  const base = { current, book, method, bookRow: row.rowNumber, bookName: row.name.trim() };
  if (current === null) return { ...base, verdict: "MISSING", reason: null };
  if (sameMoney(current, book)) return { ...base, verdict: "OK", reason: null };
  return { ...base, verdict: "WRONG", reason: reasonWhenWrong };
}

export function auditSellingPrice(line: AuditLineInput, index: BookIndex): FieldAudit {
  const po = describe(line.poDescription);
  const current = line.currentPrice === null ? null : fixed4(line.currentPrice);
  // 1. The book row named exactly as the PO line.
  const byName = index.sellingByName.get(wordingKey(line.poDescription)) ?? [];
  let candidate: { row: BookRow; method: FieldAudit["method"] } | null = null;
  if (byName.length > 0) {
    const prices = distinctPrices(byName);
    if (prices.length > 1) return none(current, "NEEDS_PERSON", `the Selling Prices book has ${byName.length} rows named "${line.poDescription.trim()}" with different prices (${prices.join(", ")})`);
    candidate = { row: byName[0], method: "PO_NAME" };
  } else if (line.product) {
    // 2. A book row matched (HIGH) to the line's product, whose wording is the same item as the PO line.
    const rows = index.sellingByProduct.get(line.product.id) ?? [];
    const same = rows.filter((r) => compare(describe(r.name), po).level === "SAME");
    const prices = distinctPrices(same);
    if (prices.length > 1) return none(current, "NEEDS_PERSON", `several Selling Prices rows fit this product with different prices (${prices.join(", ")})`);
    if (same.length > 0) candidate = { row: same[0], method: "PRODUCT_MATCH" };
    else if (rows.length > 0) {
      const c = compare(describe(rows[0].name), po);
      return none(current, "NEEDS_PERSON", `the book row "${rows[0].name.trim()}" (${fixed4(rows[0].price!)}) is for this product but not certainly the PO item: ${c.level === "DIFFERENT" ? c.conflicts.join("; ") : c.level === "NEAR" ? c.differences.join("; ") : ""}`, { bookName: rows[0].name.trim(), bookRow: rows[0].rowNumber });
    }
  }
  if (!candidate) return none(current, "NO_BOOK", "no Selling Prices row for this item");
  const fit = bookFitsLine(describe(candidate.row.name), line.lineUnit, line.product?.unit ?? null);
  if (!fit.ok) return none(current, "NEEDS_PERSON", fit.reason, { bookName: candidate.row.name.trim(), bookRow: candidate.row.rowNumber, book: fixed4(candidate.row.price!), method: candidate.method });
  const result = decide(current, candidate.row, candidate.method);
  if (result.verdict === "WRONG" && line.invoicedPrices.length > 0 && line.invoicedPrices.every((p) => current !== null && sameMoney(p, current))) {
    return { ...result, verdict: "INVOICED", reason: `the customer was invoiced in SAP at ${current}: correct the invoice in SAP first, then re-run` };
  }
  return result;
}

export function auditBuyingCost(line: AuditLineInput, index: BookIndex): FieldAudit {
  const inUse = line.costInUse === null ? null : fixed4(line.costInUse);
  if (!line.product) return none(inUse, "NEEDS_PERSON", "the line has no catalogue product, so its SAP code is unknown");
  const rows = index.buyingByCode.get(codeKey(line.product.code)) ?? [];
  if (rows.length === 0) return none(inUse, "NO_BOOK", `no Buying Costs row for SAP code ${line.product.code}`);
  const prices = distinctPrices(rows);
  if (prices.length > 1) return none(inUse, "NEEDS_PERSON", `the Buying Costs book has ${rows.length} rows for ${line.product.code} with different costs (${prices.join(", ")})`);
  const row = rows[0];
  const book = describe(row.name);
  const c = compare(book, describe(line.poDescription));
  if (c.level !== "SAME") {
    return none(inUse, "NEEDS_PERSON", `the book item "${row.name.trim()}" (${fixed4(row.price!)}) is not certainly the PO item "${line.poDescription.trim()}": ${c.level === "DIFFERENT" ? c.conflicts.join("; ") : c.differences.join("; ")}`, { bookName: row.name.trim(), bookRow: row.rowNumber, book: fixed4(row.price!), method: "SAP_CODE" });
  }
  const fit = bookFitsLine(book, line.lineUnit, line.product.unit);
  if (!fit.ok) return none(inUse, "NEEDS_PERSON", fit.reason, { bookName: row.name.trim(), bookRow: row.rowNumber, book: fixed4(row.price!), method: "SAP_CODE" });
  const result = decide(inUse, row, "SAP_CODE");
  // The trip result already uses the book cost, but the cost written on the line differs: correct the line too, so the
  // order screen, the handover and any later re-costing agree.
  if (result.verdict === "OK" && line.currentCost !== null && !sameMoney(line.currentCost, result.book!)) {
    return { ...result, verdict: "WRONG", current: fixed4(line.currentCost), reason: "the trip result already uses the book cost, but the cost on the order line differs" };
  }
  return result;
}

export function auditLine(line: AuditLineInput, index: BookIndex): LineAudit {
  const price = auditSellingPrice(line, index);
  const cost = auditBuyingCost(line, index);
  const flags: string[] = [];
  if (line.product && compare(describe(line.product.name), describe(line.poDescription)).level === "DIFFERENT") {
    flags.push(`PRODUCT_DIFFERS_FROM_PO: the line points at "${line.product.name}" (${line.product.code}), which is not the PO item "${line.poDescription.trim()}"; its catalogue cost may be wrong for this line`);
  }
  const finalPrice = price.verdict === "WRONG" || price.verdict === "MISSING" ? price.book : price.current;
  const finalCost = cost.verdict === "WRONG" || cost.verdict === "MISSING" ? cost.book : cost.current;
  if (finalPrice !== null && finalCost !== null && D(finalCost).greaterThan(D(finalPrice))) flags.push(`COST_ABOVE_PRICE: cost ${finalCost} is above price ${finalPrice}`);
  return { line, price, cost, flags };
}

/** A field the correction will write: only HIGH book values for WRONG or MISSING. */
export function willWrite(f: FieldAudit): boolean {
  return (f.verdict === "WRONG" || f.verdict === "MISSING") && f.book !== null;
}

export type AuditSummary = {
  lines: number;
  price: Record<Verdict, number>;
  cost: Record<Verdict, number>;
  priceWrites: number;
  costWrites: number;
  linesCorrected: number;
  flagged: number;
};

export function summariseAudit(audits: readonly LineAudit[]): AuditSummary {
  const zero = (): Record<Verdict, number> => ({ OK: 0, WRONG: 0, MISSING: 0, INVOICED: 0, NEEDS_PERSON: 0, NO_BOOK: 0 });
  const price = zero();
  const cost = zero();
  for (const a of audits) {
    price[a.price.verdict] += 1;
    cost[a.cost.verdict] += 1;
  }
  return {
    lines: audits.length,
    price,
    cost,
    priceWrites: audits.filter((a) => willWrite(a.price)).length,
    costWrites: audits.filter((a) => willWrite(a.cost)).length,
    linesCorrected: audits.filter((a) => willWrite(a.price) || willWrite(a.cost)).length,
    flagged: audits.filter((a) => a.flags.length > 0).length,
  };
}

const CSV_HEAD = ["ORDER", "CUSTOMER", "LINE", "PO_DESCRIPTION", "LINE_UNIT", "QTY", "PRODUCT_CODE", "PRODUCT_NAME", "PRODUCT_UNIT", "PRICE_NOW", "PRICE_BOOK", "PRICE_VERDICT", "PRICE_HOW", "PRICE_BOOK_ROW", "PRICE_BOOK_NAME", "PRICE_REASON", "COST_IN_USE", "COST_IN_USE_FROM", "COST_ON_LINE", "COST_BOOK", "COST_VERDICT", "COST_BOOK_ROW", "COST_BOOK_NAME", "COST_REASON", "INVOICED_PRICES", "FLAGS"];

const cell = (v: unknown) => {
  const t = v === null || v === undefined ? "" : String(v);
  // Spreadsheet formula injection guard, as everywhere else in the app.
  const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function auditCsv(audits: readonly LineAudit[]): string {
  const rows = audits.map((a) => [
    a.line.orderReference, a.line.customerName, a.line.lineNumber, a.line.poDescription, a.line.lineUnit, a.line.quantity,
    a.line.product?.code ?? "", a.line.product?.name ?? "", a.line.product?.unit ?? "",
    a.price.current ?? "", a.price.book ?? "", a.price.verdict, a.price.method ?? "", a.price.bookRow ?? "", a.price.bookName ?? "", a.price.reason ?? "",
    a.line.costInUse ?? "", a.line.costInUseFrom ?? "", a.line.currentCost ?? "", a.cost.book ?? "", a.cost.verdict, a.cost.bookRow ?? "", a.cost.bookName ?? "", a.cost.reason ?? "",
    a.line.invoicedPrices.join(" "), a.flags.join(" | "),
  ]);
  return [CSV_HEAD, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
