import { Prisma } from "@prisma/client";
import { compare, describe, priceBasis, unitKind, type Attrs, type BookRow, type Closeness, type ReconciledRow } from "@/lib/pricing/price-book-core";
import { endUnit, productUnit } from "@/lib/products/end-unit";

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
 *   Buying (Milestone 34, the business rule): the buying cost of a product is EXACTLY the Avg_Cost on its SAP code's
 *            row, in the product's own unit -- the unit word at the END of its description (lib/products/end-unit.ts:
 *            "Apple Top Red Per Kg" -> KG, "Apples Fuji Mk4 18Kg Box" -> BOX, "Apples Fuji 1.5Kg" -> one pack).
 *            The line's product is kept when it is the PO item (same, or differing only in wording such as ECON,
 *            FRESH, LOCAL); its line unit must be of the product's unit kind.
 *            When the line points at a DIFFERENT item (e.g. "APPLES T/R P/KG" on the 18 kg box 0668), the line is
 *            RE-LINKED to the product that is the PO item -- automatically only when exactly one book item is the PO
 *            item and is sold the way the PO sells it (per kg / per pack / per box); otherwise a person chooses
 *            (decision ORDER:LINE=SAPCODE). A re-link takes that product's unit and its exact Avg_Cost. The quantity
 *            is kept: it is the PO's quantity in the PO's own unit.
 * Anything uncertain is reported for a person and never written. Units are never converted.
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

/** A correction of the line's product: the PO item is another SAP item. */
export type Relink = { product: AuditProduct; unit: string; how: "AUTO" | "DECIDED"; why: string };

export type LineAudit = {
  line: AuditLineInput;
  price: FieldAudit;
  cost: FieldAudit;
  /** Non-null when the line will be (or would be) re-linked to the product that is the PO item. */
  relink: Relink | null;
  /** For a person: the book items that could be the PO item ("CODE name @cost; ..."). */
  choices: string;
  flags: string[];
};

export type BookIndex = {
  sellingByName: Map<string, BookRow[]>;
  sellingByProduct: Map<string, ReconciledRow[]>;
  buyingByCode: Map<string, BookRow[]>;
  /** Catalogue products by SAP code, so a buying row can become the line's product. */
  productsByCode: Map<string, AuditProduct>;
};

/** Lower-case words, punctuation dropped: how a PO line and a book name are compared for "the same wording". */
export function wordingKey(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const codeKey = (v: string | null | undefined) => (v ?? "").trim().toUpperCase();
const usable = (r: BookRow) => r.price !== null && (r.status === "VALID" || r.status === "DUPLICATE_SAME_PRICE" || r.status === "DUPLICATE_CONFLICT");

export function buildBookIndex(selling: readonly ReconciledRow[], buying: readonly BookRow[], products: readonly AuditProduct[] = []): BookIndex {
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
  const productsByCode = new Map(products.map((p) => [codeKey(p.code), p]));
  return { sellingByName, sellingByProduct, buyingByCode, productsByCode };
}

const sameMoney = (a: string, b: string) => D(a).minus(D(b)).abs().lessThan("0.00005");
/**
 * Selling prices only: the TM book carries three decimals (2.501) where POs and invoices carry two (2.50). A difference
 * below half a cent is rounding, not a wrong price.
 */
const samePrice = (a: string, b: string) => D(a).minus(D(b)).abs().lessThan("0.005");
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

function decide(current: string | null, row: BookRow, method: FieldAudit["method"], reasonWhenWrong: string | null = null, kind: "PRICE" | "COST" = "COST"): FieldAudit {
  const book = fixed4(row.price!);
  const base = { current, book, method, bookRow: row.rowNumber, bookName: row.name.trim() };
  if (current === null) return { ...base, verdict: "MISSING", reason: null };
  if (sameMoney(current, book)) return { ...base, verdict: "OK", reason: null };
  if (kind === "PRICE" && samePrice(current, book)) return { ...base, verdict: "OK", reason: `rounding: the book has ${book}, the line ${current}` };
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
  const fit = bookFitsLine(describe(candidate.row.name), line.lineUnit, line.product ? productUnit(line.product) : null);
  if (!fit.ok) return none(current, "NEEDS_PERSON", fit.reason, { bookName: candidate.row.name.trim(), bookRow: candidate.row.rowNumber, book: fixed4(candidate.row.price!), method: candidate.method });
  const result = decide(current, candidate.row, candidate.method, null, "PRICE");
  if (result.verdict === "WRONG" && line.invoicedPrices.length > 0 && line.invoicedPrices.every((p) => current !== null && sameMoney(p, current))) {
    return { ...result, verdict: "INVOICED", reason: `the customer was invoiced in SAP at ${current}: correct the invoice in SAP first, then re-run` };
  }
  return result;
}

/** Differences that do not change the item: wording only (ECON, FRESH, LOCAL, LARGE, IMPORTED...). */
function onlyWording(c: Closeness): boolean {
  return c.level === "SAME" || (c.level === "NEAR" && c.differences.every((d) => d.startsWith("grade/origin")));
}

/** Is a product sold the way the PO line sells (per kg / per pack / per box)? */
function soldLikePo(po: Attrs, unit: string | null, lineUnit: string): boolean {
  const kind = unitKind(unit);
  const basis = priceBasis(po);
  if (basis === "KG") return kind === "KG";
  if (basis === "BOX") return kind === "BOX";
  if (basis === "PACK") return kind === "PACK";
  return kind === unitKind(lineUnit);
}

function rowCost(row: BookRow) {
  return fixed4(row.price!);
}

export type CostDecision = { cost: FieldAudit; relink: Relink | null; choices: string };

/**
 * The buying cost of the line, exactly the Avg_Cost of the right product's row (see the module comment).
 * `decided` is a person's choice of SAP code for this line (ORDER:LINE=CODE), used when the line points at a
 * different item than the PO and the book offers more than one candidate.
 */
export function auditBuyingCostAndProduct(line: AuditLineInput, index: BookIndex, decided: string | null = null): CostDecision {
  const inUse = line.costInUse === null ? null : fixed4(line.costInUse);
  const po = describe(line.poDescription);
  const finish = (row: BookRow, relink: Relink | null): CostDecision => {
    const result = decide(inUse, row, "SAP_CODE");
    let cost = result;
    if (relink && result.verdict === "OK") cost = { ...result, verdict: "WRONG", reason: "the line is re-linked to the PO item; its cost is that product's" };
    else if (result.verdict === "OK" && line.currentCost !== null && !sameMoney(line.currentCost, result.book!)) cost = { ...result, verdict: "WRONG", current: fixed4(line.currentCost), reason: "the trip result already uses the book cost, but the cost on the order line differs" };
    return { cost, relink, choices: "" };
  };

  // 1. A person's decision for this line.
  if (decided) {
    const code = codeKey(decided);
    const rows = index.buyingByCode.get(code) ?? [];
    const product = index.productsByCode.get(code);
    if (!product) return { cost: none(inUse, "NEEDS_PERSON", `decision: SAP code ${decided} is not an active catalogue product`), relink: null, choices: "" };
    if (rows.length === 0) return { cost: none(inUse, "NEEDS_PERSON", `decision: SAP code ${decided} has no Buying Costs row`), relink: null, choices: "" };
    if (distinctPrices(rows).length > 1) return { cost: none(inUse, "NEEDS_PERSON", `decision: the Buying Costs book has rows for ${decided} with different costs`), relink: null, choices: "" };
    const unit = productUnit(product);
    if (!unit) return { cost: none(inUse, "NEEDS_PERSON", `decision: ${product.name} has no unit`), relink: null, choices: "" };
    if (!soldLikePo(po, unit, line.lineUnit)) return { cost: none(inUse, "NEEDS_PERSON", `decision refused: ${product.code} ${product.name} is sold per ${unit}, but the PO "${line.poDescription.trim()}" is not`), relink: null, choices: "" };
    const same = line.product && codeKey(line.product.code) === code;
    const relink: Relink | null = same ? null : { product, unit: unitKind(line.lineUnit) === unitKind(unit) ? line.lineUnit : unit, how: "DECIDED", why: `decided: the PO item is ${product.code} ${product.name}` };
    return finish(rows[0], relink);
  }

  // 2. The line's own product, when it is the PO item and sold in the line's kind of unit. The product a person put on
  //    the line stands unless the PO says it is a different size, count, pack or form ("Stir Fry 400G" for
  //    "STIR FRY MIX 400G" stands; "Blueberries 125G Pnt" for "BLUE BERRIES 500g" does not).
  const own = line.product ? compare(describe(line.product.name), po) : null;
  const ownStands = own !== null && (own.level !== "DIFFERENT" || own.conflicts.every((c) => c.startsWith("different words")));
  let ownProblem: CostDecision | null = null;
  if (line.product && own && ownStands) {
    const rows = index.buyingByCode.get(codeKey(line.product.code)) ?? [];
    const ownUnit = productUnit(line.product);
    if (rows.length === 0) {
      const noBook: CostDecision = { cost: none(inUse, "NO_BOOK", `no Buying Costs row for SAP code ${line.product.code}`), relink: null, choices: "" };
      // In the line's kind of unit: nothing to correct. In another (a box product on a per-kg line): look for the PO item.
      if (!ownUnit || unitKind(ownUnit) === unitKind(line.lineUnit)) return noBook;
      ownProblem = noBook;
    } else if (distinctPrices(rows).length > 1) return { cost: none(inUse, "NEEDS_PERSON", `the Buying Costs book has ${rows.length} rows for ${line.product.code} with different costs (${distinctPrices(rows).join(", ")})`), relink: null, choices: "" };
    else {
      const unit = ownUnit;
      if (!unit) return { cost: none(inUse, "NEEDS_PERSON", `${line.product.name} has no unit word at the end of its description and no catalogue unit`), relink: null, choices: "" };
      if (unitKind(unit) === unitKind(line.lineUnit)) return finish(rows[0], null);
      // Sold in another kind of unit than the line (a box product on a per-kg or per-punnet PO line): look for the
      // product that is the PO item below; if there is none, this is left for a person.
      ownProblem = { cost: none(inUse, "NEEDS_PERSON", `the product ${line.product.code} is sold per ${unit} (Avg_Cost ${rowCost(rows[0])} per ${unit}), but the line is per ${line.lineUnit}`, { book: rowCost(rows[0]), bookRow: rows[0].rowNumber, bookName: rows[0].name.trim(), method: "SAP_CODE" }), relink: null, choices: "" };
    }
  }

  // 3. The line points at a different item than the PO (or at none): find the product that IS the PO item.
  const candidates: { row: BookRow; product: AuditProduct; unit: string }[] = [];
  for (const [code, rows] of index.buyingByCode) {
    const row = rows[0];
    if (distinctPrices(rows).length > 1) continue;
    const product = index.productsByCode.get(code);
    if (!product) continue;
    if (line.product && product.id === line.product.id) continue;
    if (!onlyWording(compare(describe(row.name), po))) continue;
    const unit = productUnit(product) ?? endUnit(row.name);
    if (!unit || !soldLikePo(po, unit, line.lineUnit)) continue;
    candidates.push({ row, product, unit });
  }
  const choices = candidates.map((c) => `${c.product.code} ${c.product.name} @${rowCost(c.row)}/${c.unit}`).join("; ");
  const why = !line.product ? "the line has no catalogue product" : ownProblem ? `the line's product ${line.product.code} "${line.product.name}" is not sold per ${line.lineUnit} as the PO line is` : `the line points at ${line.product.code} "${line.product.name}", which is not the PO item "${line.poDescription.trim()}"`;
  if (candidates.length === 1) {
    const c = candidates[0];
    const relink: Relink = { product: c.product, unit: unitKind(line.lineUnit) === unitKind(c.unit) ? line.lineUnit : c.unit, how: "AUTO", why: `${why}; the PO item is ${c.product.code} ${c.product.name} (the only book item that is)` };
    return finish(c.row, relink);
  }
  if (candidates.length > 1) return { cost: none(inUse, "NEEDS_PERSON", `${why}; choose the product: ${choices}`), relink: null, choices };
  if (ownProblem) return ownProblem;
  return { cost: none(inUse, "NEEDS_PERSON", `${why}; no Buying Costs item is certainly the PO item`), relink: null, choices: "" };
}

/** Compatibility: the cost decision alone. */
export function auditBuyingCost(line: AuditLineInput, index: BookIndex): FieldAudit {
  return auditBuyingCostAndProduct(line, index).cost;
}

export function auditLine(line: AuditLineInput, index: BookIndex, decided: string | null = null): LineAudit {
  const { cost, relink, choices } = auditBuyingCostAndProduct(line, index, decided);
  // The selling price is checked against the line as it will be: a re-link changes the product and possibly the unit.
  const price = auditSellingPrice(relink ? { ...line, product: relink.product, lineUnit: relink.unit } : line, index);
  const flags: string[] = [];
  const ownVsPo = line.product ? compare(describe(line.product.name), describe(line.poDescription)) : null;
  if (!relink && line.product && ownVsPo?.level === "DIFFERENT" && !ownVsPo.conflicts.every((c) => c.startsWith("different words"))) {
    flags.push(`PRODUCT_DIFFERS_FROM_PO: the line points at "${line.product.name}" (${line.product.code}), which is not the PO item "${line.poDescription.trim()}"; its catalogue cost may be wrong for this line`);
  }
  const finalPrice = price.verdict === "WRONG" || price.verdict === "MISSING" ? price.book : price.current;
  const finalCost = cost.verdict === "WRONG" || cost.verdict === "MISSING" ? cost.book : cost.current;
  if (finalPrice !== null && finalCost !== null && D(finalCost).greaterThan(D(finalPrice))) flags.push(`COST_ABOVE_PRICE: cost ${finalCost} is above price ${finalPrice}`);
  return { line, price, cost, relink, choices, flags };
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
  relinks: number;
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
    relinks: audits.filter((a) => a.relink !== null).length,
    linesCorrected: audits.filter((a) => willWrite(a.price) || willWrite(a.cost)).length,
    flagged: audits.filter((a) => a.flags.length > 0).length,
  };
}

const CSV_HEAD = ["ORDER", "CUSTOMER", "LINE", "PO_DESCRIPTION", "LINE_UNIT", "QTY", "PRODUCT_CODE", "PRODUCT_NAME", "PRODUCT_UNIT", "PRICE_NOW", "PRICE_BOOK", "PRICE_VERDICT", "PRICE_HOW", "PRICE_BOOK_ROW", "PRICE_BOOK_NAME", "PRICE_REASON", "COST_IN_USE", "COST_IN_USE_FROM", "COST_ON_LINE", "COST_BOOK", "COST_VERDICT", "COST_BOOK_ROW", "COST_BOOK_NAME", "COST_REASON", "RELINK_TO", "RELINK_UNIT", "RELINK_WHY", "CHOICES", "INVOICED_PRICES", "FLAGS"];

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
    a.relink ? `${a.relink.product.code} ${a.relink.product.name}` : "", a.relink?.unit ?? "", a.relink?.why ?? "", a.choices,
    a.line.invoicedPrices.join(" "), a.flags.join(" | "),
  ]);
  return [CSV_HEAD, ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}
