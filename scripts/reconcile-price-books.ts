/**
 * Milestone 31 -- reconcile the Selling Prices book and the Buying Costs book
 * against the product catalogue, write an auditable report, and (only when
 * asked) apply the result through the same code the Prices screen uses.
 *
 *   REPORT ONLY against the live catalogue (changes nothing):
 *     npm run db:reconcile-price-books -- --selling "business-data\prices\willsgroove_price_book.xlsx" --buying "business-data\prices\Willsgrove_Buying_costs_price_book.xlsx"
 *
 *   REPORT ONLY against a catalogue CSV, no database at all:
 *     ... --catalogue "business-data\products_with_units_corrected.csv"
 *
 *   APPLY (database mode only): add --apply for a dry run of the save, then --apply --confirm to save.
 *     --list-code WILLSGROVE-USD   selling price list (must exist and be active)
 *     --from 2026-12-17            date the prices apply from (default: today, Harare)
 *     --selling-decisions <csv>    reviewed decisions for selling rows: ROW,PRODUCT_CODE (blank code = leave the row out)
 *     --buying-decisions <csv>     the same for buying rows
 *     --out <dir>                  report folder (default business-data/prices/reconciliation-<date>)
 *
 * What is applied: rows the engine matched with HIGH confidence, plus rows a
 * person decided in a decisions file. Everything else is reported and left
 * alone. The selling book only ever writes selling prices; the buying book
 * only ever writes buying costs. Each book is saved in ONE transaction (all
 * or nothing), and running it again changes nothing that is already right.
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { readPriceBook, type PriceBookFile } from "@/lib/pricing/sheet-file";
import { crossCheckFlags, indexCatalogue, reconcileBook, type CatalogueIndex, type ReconciledRow } from "@/lib/pricing/price-book-core";
import { bookCsv, coverageCsv, proposedUnitCorrections, summaryText, toCsv, type ReportProduct } from "@/lib/pricing/price-book-report";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const has = (flag: string) => process.argv.includes(`--${flag}`);

function harareToday(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Harare" });
}

async function readBook(file: string | undefined, expect: "SELLING_BOOK" | "BUYING_BOOK"): Promise<Extract<PriceBookFile, { ok: true }> | null> {
  if (!file) return null;
  const book = await readPriceBook(readFileSync(file), basename(file));
  if (!book.ok) throw new Error(`${file}: ${book.message}`);
  if (book.layout.signature !== expect) throw new Error(`${file} does not look like the ${expect === "SELLING_BOOK" ? "Selling Prices book (Order Code, Name, Supplier, Nett Cost)" : "Buying Costs book (ItemCode, Description, Avg_Cost)"}; it was not read. Check you passed the right file to --${expect === "SELLING_BOOK" ? "selling" : "buying"}.`);
  return book;
}

function catalogueFromCsv(file: string): ReportProduct[] {
  const rows = parseCsvRecords(stripBom(readFileSync(file, "utf8")));
  const head = rows[0].map((h) => h.trim().toUpperCase());
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`${file}: no ${name} column.`);
    return i;
  };
  const [code, name, group, unit] = [col("CODE"), col("ITEM DESCRIPTION"), col("ITEM GROUP"), col("UNIT")];
  return rows
    .slice(1)
    .filter((r) => (r[code] ?? "").trim() && (r[name] ?? "").trim())
    .map((r) => ({ id: r[code].trim(), code: r[code].trim(), name: r[name].trim(), unit: (r[unit] ?? "").trim().toUpperCase() || null, group: (r[group] ?? "").trim() || null }));
}

function readDecisions(file: string | undefined, codeToId: ReadonlyMap<string, string>): { rowNumber: number; productId: string | null }[] {
  if (!file) return [];
  const rows = parseCsvRecords(stripBom(readFileSync(file, "utf8")));
  const head = rows[0].map((h) => h.trim().toUpperCase());
  const r = head.indexOf("ROW");
  const c = head.indexOf("PRODUCT_CODE");
  if (r < 0 || c < 0) throw new Error(`${file}: needs ROW and PRODUCT_CODE columns.`);
  return rows.slice(1).filter((x) => (x[r] ?? "").trim()).map((x) => {
    const rowNumber = Number(x[r]);
    if (!Number.isInteger(rowNumber) || rowNumber < 1) throw new Error(`${file}: "${x[r]}" is not a row number.`);
    const code = (x[c] ?? "").trim();
    if (!code) return { rowNumber, productId: null };
    const id = codeToId.get(code);
    if (!id) throw new Error(`${file}: row ${rowNumber} names product code ${code}, which is not an active product.`);
    return { rowNumber, productId: id };
  });
}

async function main() {
  const sellingFile = arg("selling");
  const buyingFile = arg("buying");
  if (!sellingFile && !buyingFile) throw new Error('Give --selling "<Selling Prices book>" and/or --buying "<Buying Costs book>".');
  const catalogueFile = arg("catalogue");
  const apply = has("apply");
  const confirm = has("confirm");
  if (apply && catalogueFile) throw new Error("--apply needs the database; it cannot be used with --catalogue.");
  const out = arg("out") ?? join("business-data", "prices", `reconciliation-${harareToday()}`);
  mkdirSync(out, { recursive: true });

  const selling = await readBook(sellingFile, "SELLING_BOOK");
  const buying = await readBook(buyingFile, "BUYING_BOOK");

  let products: ReportProduct[];
  let aliases = new Map<string, string>();
  let legacyAliases = new Map<string, string>();
  let disconnect: () => Promise<void> = async () => {};
  if (catalogueFile) {
    products = catalogueFromCsv(catalogueFile);
  } else {
    const { prisma } = await import("@/lib/prisma");
    disconnect = () => prisma.$disconnect();
    const [rows, alias] = await Promise.all([
      prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true, category: true } }),
      prisma.priceSheetAlias.findMany({ select: { aliasKey: true, productId: true, confirmedAt: true } }),
    ]);
    products = rows.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure?.trim().toUpperCase() || null, group: p.category }));
    aliases = new Map(alias.filter((a) => a.confirmedAt).map((a) => [a.aliasKey, a.productId]));
    legacyAliases = new Map(alias.filter((a) => !a.confirmedAt).map((a) => [a.aliasKey, a.productId]));
  }
  try {
    const index: CatalogueIndex = indexCatalogue(products);
    const sellRows: ReconciledRow[] | null = selling ? reconcileBook(selling.rows, index, { codeIsSap: selling.layout.codeIsSap, allowEquivalents: true, aliases, legacyAliases }) : null;
    const buyRows: ReconciledRow[] | null = buying ? reconcileBook(buying.rows, index, { codeIsSap: buying.layout.codeIsSap, allowEquivalents: false, aliases, legacyAliases }) : null;
    if (sellRows && buyRows) {
      const cost = new Map<string, string>();
      for (const r of buyRows) if (r.outcome === "APPLY" && r.match?.product && r.price) cost.set(r.match.product.id, r.price);
      crossCheckFlags(sellRows, cost);
    }
    const now = new Date().toISOString();
    if (sellRows) writeFileSync(join(out, "selling-reconciliation.csv"), bookCsv(sellRows));
    if (buyRows) writeFileSync(join(out, "buying-reconciliation.csv"), bookCsv(buyRows));
    const cov = coverageCsv(products, sellRows ?? [], buyRows ?? []);
    writeFileSync(join(out, "catalogue-coverage.csv"), cov.csv);
    writeFileSync(join(out, "proposed-unit-corrections.csv"), proposedUnitCorrections([...(sellRows ?? []), ...(buyRows ?? [])]));
    // A blank decisions template for the rows that need a person: fill PRODUCT_CODE (or leave blank to keep a row out).
    const pending = (rows: ReconciledRow[] | null) => (rows ?? []).filter((r) => r.outcome === "CONFIRM" || r.outcome === "CONFLICT" || r.outcome === "UNRESOLVED");
    const template = (rows: ReconciledRow[] | null) => toCsv([["ROW", "PRODUCT_CODE", "SOURCE_DESCRIPTION", "SOURCE_PRICE", "OUTCOME", "PROPOSED_CODE", "PROPOSED_NAME", "WHY", "OTHER_CANDIDATES"], ...pending(rows).map((r) => [r.rowNumber, "", r.name, r.price ?? r.rawPrice, r.outcome, r.match?.product?.code ?? "", r.match?.product?.name ?? "", r.match?.reasons.join(" | ") ?? "", r.match?.suggestions.map((s) => `${s.code} ${s.name}`).join(" ; ") ?? ""])]);
    if (sellRows) writeFileSync(join(out, "selling-decisions-template.csv"), template(sellRows));
    if (buyRows) writeFileSync(join(out, "buying-decisions-template.csv"), template(buyRows));
    const ignored = [...(selling?.layout.ignoredColumns ?? []), ...(buying?.layout.ignoredColumns ?? [])].map((c) => `${c.header} (${c.why})`);
    const summary = summaryText({ generatedAt: now, mode: catalogueFile ? `offline, catalogue ${basename(catalogueFile)}` : `database, ${aliases.size} names confirmed in M31, ${legacyAliases.size} older names (proposals only)`, sellingFile: selling ? `${selling.fileName} [sheet ${selling.sheetName}, sha256 ${selling.sha256.slice(0, 16)}...]` : null, buyingFile: buying ? `${buying.fileName} [sheet ${buying.sheetName}, sha256 ${buying.sha256.slice(0, 16)}...]` : null, products, selling: sellRows, buying: buyRows, ignoredColumns: ignored });
    writeFileSync(join(out, "summary.txt"), summary.text);
    console.log(summary.text);
    console.log(`Report written to ${out}`);

    if (!apply) return;
    const { prisma } = await import("@/lib/prisma");
    const { applyPriceBook, planPriceBook } = await import("@/lib/pricing/price-admin");
    const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
    if (!actor) throw new Error("No active administrator found to record as the author.");
    const from = arg("from") ?? harareToday();
    const codeToId = new Map(products.map((p) => [p.code, p.id]));
    console.log(`\n${confirm ? "SAVING" : "APPLY DRY RUN (nothing is saved; add --confirm)"} - prices apply from ${from} - recorded as ${actor.email}`);
    const run = async (book: Extract<PriceBookFile, { ok: true }>, target: { kind: "SELLING"; priceListId: string } | { kind: "BUYING" }, decisionsFile: string | undefined) => {
      const decisions = readDecisions(decisionsFile, codeToId);
      if (!confirm) {
        const planned = await planPriceBook(book, target);
        if (!planned.ok) throw new Error(planned.message);
        const s = planned.plan.summary;
        console.log(`  ${target.kind}: would write ${s.apply} high-confidence rows (${s.productsPriced} products) + ${decisions.filter((d) => d.productId).length} person decisions; ${s.confirm + s.unresolved + s.conflicts} rows left for a person`);
        return;
      }
      const r = await applyPriceBook({ book, target, effectiveFrom: from, decisions, saveAliases: true, via: "SCRIPT", timeoutMs: 300_000 }, actor.id);
      if (!r.ok) throw new Error(`${target.kind}: ${r.message}`);
      console.log(`  ${target.kind}: added ${r.created}, changed ${r.changed}, already right ${r.unchanged}, left for a person ${r.skipped}${r.batchId ? ` (batch ${r.batchId})` : ""}`);
      writeFileSync(join(out, `${target.kind.toLowerCase()}-apply-result.csv`), toCsv([["ROW", "NAME", "PRODUCT_CODE", "STATUS", "MESSAGE"], ...r.outcomes.map((o) => [o.rowNumber, o.name, o.productCode ?? "", o.status, o.message ?? ""])]));
    };
    // Buying first: the selling plan checks each price against the verified cost of the same product.
    if (buying) await run(buying, { kind: "BUYING" }, arg("buying-decisions"));
    if (selling) {
      const code = (arg("list-code") ?? "WILLSGROVE-USD").trim().toUpperCase();
      const list = await prisma.priceList.findUnique({ where: { code }, select: { id: true, currencyCode: true, status: true } });
      if (!list) throw new Error(`Price list ${code} not found. Create it on Admin > Price lists, or pass --list-code.`);
      if (list.currencyCode !== "USD") throw new Error(`Price list ${code} is ${list.currencyCode}, not USD.`);
      await run(selling, { kind: "SELLING", priceListId: list.id }, arg("selling-decisions"));
    }
  } finally {
    await disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
