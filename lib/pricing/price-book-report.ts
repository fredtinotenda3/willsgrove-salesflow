/**
 * Milestone 31 -- the auditable reconciliation report (pure, no database).
 *
 * Every source row of both books gets exactly one outcome, every catalogue
 * product gets a coverage status, and the summary is computed from those
 * rows (never estimated). Used by scripts/reconcile-price-books.ts in both
 * its offline (catalogue CSV) and database modes.
 */
import { coverage, describe, summariseBook, type BookSummary, type ReconciledRow } from "@/lib/pricing/price-book-core";

/** Item groups that hold fresh produce in the SAP catalogue (the books price produce only). */
export const PRODUCE_GROUPS = new Set(["Fruits", "Veg", "Banana", "Citrus", "Apples", "Grapes", "Stone Fruits", "Brassica", "Pepper", "Tomatoes", "Onions"]);

export type ReportProduct = { id: string; code: string; name: string; unit: string | null; group: string | null };

const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
export const toCsv = (rows: readonly (readonly unknown[])[]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

export function bookCsv(rows: readonly ReconciledRow[]): string {
  return toCsv([
    ["ROW", "SOURCE_CODE", "SOURCE_DESCRIPTION", "SOURCE_PRICE", "IMPORT_PRICE", "OUTCOME", "CONFIDENCE", "METHOD", "PRODUCT_CODE", "PRODUCT_NAME", "PRODUCT_UNIT", "SAME_PRODUCT_CODES", "UNIT_CHECK", "REASONS", "FLAGS", "SUGGESTIONS (code name)"],
    ...rows.map((r) => [
      r.rowNumber,
      r.code ?? "",
      r.name,
      r.rawPrice,
      r.price ?? "",
      r.outcome,
      r.match?.confidence ?? "",
      r.match?.method ?? "",
      r.match?.product?.code ?? "",
      r.match?.product?.name ?? "",
      r.match?.product?.unit ?? "",
      r.match?.equivalents.map((e) => e.code).join(" ") ?? "",
      r.match?.unit ? (r.match.unit.ok ? `OK${r.match.unit.note ? `: ${r.match.unit.note}` : ""}` : `PROBLEM: ${r.match.unit.reason}`) : "",
      [r.problem, ...(r.match?.reasons ?? [])].filter(Boolean).join(" | "),
      r.flags.join(" | "),
      r.match?.suggestions.map((s) => `${s.code} ${s.name}`).join(" ; ") ?? "",
    ]),
  ]);
}

type Priced = { price: string; row: number; method: string };

function pricedBy(rows: readonly ReconciledRow[]): Map<string, Priced> {
  const out = new Map<string, Priced>();
  for (const r of rows) {
    if (r.outcome !== "APPLY" || !r.match?.product || !r.price) continue;
    out.set(r.match.product.id, { price: r.price, row: r.rowNumber, method: r.match.method });
    for (const e of r.match.equivalents) out.set(e.id, { price: r.price, row: r.rowNumber, method: "SAME_PRODUCT" });
  }
  return out;
}

function pendingFor(rows: readonly ReconciledRow[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const r of rows) {
    if (r.outcome !== "CONFIRM" && r.outcome !== "CONFLICT") continue;
    for (const id of [r.match?.product?.id, ...(r.match?.suggestions.map((s) => s.productId) ?? [])].filter((x): x is string => !!x)) out.set(id, [...(out.get(id) ?? []), r.rowNumber]);
  }
  return out;
}

export type CoverageStatus = "BOTH" | "SELLING_ONLY" | "BUYING_ONLY" | "NEITHER";

export function coverageCsv(products: readonly ReportProduct[], selling: readonly ReconciledRow[], buying: readonly ReconciledRow[]): { csv: string; counts: Record<CoverageStatus, number>; produceCounts: Record<CoverageStatus, number> } {
  const s = pricedBy(selling);
  const b = pricedBy(buying);
  const ps = pendingFor(selling);
  const pb = pendingFor(buying);
  const counts: Record<CoverageStatus, number> = { BOTH: 0, SELLING_ONLY: 0, BUYING_ONLY: 0, NEITHER: 0 };
  const produceCounts: Record<CoverageStatus, number> = { BOTH: 0, SELLING_ONLY: 0, BUYING_ONLY: 0, NEITHER: 0 };
  const lines: unknown[][] = [["CODE", "NAME", "UNIT", "GROUP", "STATUS", "SELLING_PRICE", "SELLING_BOOK_ROW", "SELLING_METHOD", "SELLING_ROWS_AWAITING_CONFIRMATION", "BUYING_COST", "BUYING_BOOK_ROW", "BUYING_METHOD", "BUYING_ROWS_AWAITING_CONFIRMATION"]];
  for (const p of [...products].sort((x, y) => x.code.localeCompare(y.code))) {
    const sp = s.get(p.id);
    const bp = b.get(p.id);
    const status: CoverageStatus = sp && bp ? "BOTH" : sp ? "SELLING_ONLY" : bp ? "BUYING_ONLY" : "NEITHER";
    counts[status] += 1;
    if (p.group && PRODUCE_GROUPS.has(p.group)) produceCounts[status] += 1;
    // Keep the file readable: list every product a book touches, plus produce items with nothing (the gaps to look at).
    const touched = sp || bp || ps.has(p.id) || pb.has(p.id);
    if (!touched && !(p.group && PRODUCE_GROUPS.has(p.group))) continue;
    lines.push([p.code, p.name, p.unit ?? "", p.group ?? "", status, sp?.price ?? "", sp?.row ?? "", sp?.method ?? "", (ps.get(p.id) ?? []).join(" "), bp?.price ?? "", bp?.row ?? "", bp?.method ?? "", (pb.get(p.id) ?? []).join(" ")]);
  }
  return { csv: toCsv(lines), counts, produceCounts };
}

/**
 * Catalogue units the books contradict, as proposals in the format of
 * scripts/data/product-unit-corrections.csv (CODE,ITEM DESCRIPTION,OLD UNIT,NEW UNIT,REASON).
 * Only where the product's OWN description proves it (a fixed-size pack, a
 * head, a box) -- never from the book's wording alone. Proposals only: a
 * person reviews the file and runs scripts/correct-product-units.ts.
 */
export function proposedUnitCorrections(rows: readonly ReconciledRow[]): string {
  const seen = new Set<string>();
  const out: unknown[][] = [["CODE", "ITEM DESCRIPTION", "OLD UNIT", "NEW UNIT", "REASON"]];
  for (const r of rows) {
    const p = r.match?.product;
    if (!p || !r.match?.unit || r.match.unit.ok || seen.has(p.code)) continue;
    const a = describe(p.name);
    const unit = (p.unit ?? "").toUpperCase();
    let to: string | null = null;
    let why = "";
    if (unit === "KG" && (a.multipack || a.form === "BOX" || a.form === "CRATE")) {
      to = "BOX";
      why = "Box/case in the name, priced per box in the book";
    } else if (unit === "KG" && a.size && a.size !== "1000G") {
      to = "EA";
      why = `Fixed-size pack (${a.size}) in the name, priced per pack in the book`;
    } else if (unit === "KG" && (a.form === "HEAD" || a.form === "EACH" || a.form === "BUNCH")) {
      to = a.form === "BUNCH" ? "BUNCH" : "EA";
      why = `${a.form} in the name, priced per piece in the book`;
    } else if (a.multipack && unit !== "BOX") {
      to = "BOX";
      why = "Multi-pack (N x size) is sold as a box";
    }
    if (!to) continue;
    seen.add(p.code);
    out.push([p.code, p.name, p.unit ?? "", to, why]);
  }
  return toCsv(out);
}

export function summaryText(args: {
  generatedAt: string;
  mode: string;
  sellingFile: string | null;
  buyingFile: string | null;
  products: readonly ReportProduct[];
  selling: readonly ReconciledRow[] | null;
  buying: readonly ReconciledRow[] | null;
  ignoredColumns: string[];
}): { text: string; sellingSummary: BookSummary | null; buyingSummary: BookSummary | null } {
  const sell = args.selling ? summariseBook(args.selling) : null;
  const buy = args.buying ? summariseBook(args.buying) : null;
  const cov = coverage(args.selling ?? [], args.buying ?? []);
  const produce = args.products.filter((p) => p.group && PRODUCE_GROUPS.has(p.group));
  const isProduce = new Set(produce.map((p) => p.id));
  const lines: string[] = [];
  const book = (title: string, s: BookSummary | null, file: string | null) => {
    if (!s) return;
    lines.push(``, `${title}: ${file ?? ""}`);
    lines.push(`  Source records ............................. ${s.records}`);
    lines.push(`  Usable price ............................... ${s.valid + s.duplicates}`);
    lines.push(`  Matched with HIGH confidence (to apply) .... ${s.apply}   (by SAP code ${s.byMethod.SAP_CODE}, confirmed alias ${s.byMethod.ALIAS}, exact identity ${s.byMethod.EXACT_IDENTITY})`);
    lines.push(`    catalogue products that receive a price .. ${s.productsPriced}   (incl. catalogue duplicates of the same product)`);
    lines.push(`  Awaiting a person's confirmation (MEDIUM) .. ${s.confirm}   (of these, unit problems: ${s.unitProblems})`);
    lines.push(`  Unresolved (LOW, no safe product) .......... ${s.unresolved}`);
    lines.push(`  Conflicting rows (held) .................... ${s.conflicts}`);
    lines.push(`  Duplicate rows (same price, counted once) .. ${s.duplicates}`);
    lines.push(`  Invalid (missing/zero/placeholder price) ... ${s.invalid}`);
    lines.push(`  Rows with review flags ..................... ${s.flagged}`);
    const accounted = s.apply + s.confirm + s.unresolved + s.conflicts + s.duplicates + s.invalid;
    lines.push(`  Check: every row has one outcome ........... ${accounted === s.records ? "yes" : `NO (${accounted} of ${s.records})`}`);
  };
  lines.push(`PRICE BOOK RECONCILIATION`, `Generated ${args.generatedAt} (${args.mode})`);
  lines.push(``, `Catalogue products (active) ................... ${args.products.length}`, `  of which fresh-produce groups ............... ${produce.length}`);
  book("SELLING PRICES BOOK -> Selling Price tab -> Unit Price", sell, args.sellingFile);
  book("BUYING COSTS BOOK -> Buying Cost tab -> Unit Cost", buy, args.buyingFile);
  if (args.ignoredColumns.length) lines.push(``, `Columns deliberately not read: ${args.ignoredColumns.join("; ")}`);
  lines.push(``, `CATALOGUE COVERAGE (HIGH-confidence prices only)`);
  lines.push(`  Products with BOTH a verified selling price and a verified buying cost .. ${cov.both.length}`);
  lines.push(`  Selling price only (no verified cost) ................................... ${cov.sellingOnly.length}`);
  lines.push(`  Buying cost only (no verified selling price) ............................ ${cov.buyingOnly.length}`);
  lines.push(`  Produce products with neither ........................................... ${produce.filter((p) => !cov.selling.has(p.id) && !cov.buying.has(p.id)).length} of ${produce.length}`);
  lines.push(`  Produce products missing either price ................................... ${produce.filter((p) => !(cov.selling.has(p.id) && cov.buying.has(p.id))).length} of ${produce.length}`);
  lines.push(`  (non-produce products priced by a book: selling ${[...cov.selling].filter((id) => !isProduce.has(id)).length}, buying ${[...cov.buying].filter((id) => !isProduce.has(id)).length})`);
  const open = (sell ? sell.confirm + sell.unresolved + sell.conflicts : 0) + (buy ? buy.confirm + buy.unresolved + buy.conflicts : 0);
  lines.push(``, open === 0 ? "RESULT: every usable row is reconciled with high confidence." : `RESULT: NOT complete. ${open} row(s) still need a person (confirm, choose a product, or resolve a conflict). Nothing uncertain is priced.`);
  return { text: lines.join("\n") + "\n", sellingSummary: sell, buyingSummary: buy };
}
