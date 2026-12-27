/**
 * Milestone 63 -- writes the two files the import pages take, corrected from the SAP invoices. No database is used.
 *
 *   npx tsx --conditions=react-server scripts/build-import-files.ts --products <full list.csv> --book <selling book.xlsx> [--out <folder>]
 *
 * products-import.csv        every product of the list. Unit: as SAP invoices print it; for a product on no invoice, only
 *                            a unit that contradicts its own description is corrected (the end-of-description rule).
 * selling-prices-import.csv  one row per SAP code: the invoice price, else the book's price where the match is certain.
 * selling-prices-check.csv   book rows that match no single SAP product for certain; they are in neither file.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { toCsv } from "@/lib/admin/csv";
import { indexCatalogue, reconcileBook } from "@/lib/pricing/price-book-core";
import { pricesEqual } from "@/lib/pricing/price-core";
import { readPriceBook } from "@/lib/pricing/sheet-file";
import { isFreshProduce } from "@/lib/po-parse/units";
import { endUnit } from "@/lib/products/end-unit";
import { ALL, parseCatalogue, productsCsv, sapCode, showPrice } from "@/lib/sap-catalogue/core";
import { parseSapProductCsv } from "@/lib/sap-product-csv";

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };

/** Unit for a product no invoice shows, following how SAP prints its kind: a head is EA, a 1.5Kg pack is PKT. */
function ruleUnit(name: string, unit: string, group: string | null): string {
  const rule = endUnit(name);
  if (!rule || costUnitMatches(rule, unit)) return unit;
  // An "EA" is only questioned for fresh produce: a "Cooler box" is one item, not a box of goods.
  if (unit === "EA" && !isFreshProduce(group)) return unit;
  if (rule === "HEAD") return "EA";
  return rule === "EA" && /\b1\.5\s*KG\b/i.test(name) ? "PKT" : rule;
}

async function main() {
  const [productsFile, bookFile, out] = [arg("products"), arg("book"), arg("out") ?? "business-data/import"];
  if (!productsFile || !bookFile) throw new Error("Give --products <full list.csv> and --book <selling book.xlsx>.");
  const cat = parseCatalogue(readFileSync("data/sap-catalogue/products.csv", "utf8"), readFileSync("data/sap-catalogue/selling-prices.csv", "utf8"));
  const parsed = parseSapProductCsv(readFileSync(productsFile, "utf8"));
  if (!parsed.success) throw new Error(`${productsFile}: ${parsed.errors.slice(0, 5).map((e) => `row ${e.row} ${e.message}`).join("; ")}`);
  const book = await readPriceBook(readFileSync(bookFile), basename(bookFile));
  if (!book.ok) throw new Error(`${bookFile}: ${book.message}`);

  const onInvoice = new Map(cat.products.map((p) => [p.code, p]));
  let byInvoice = 0;
  let byRule = 0;
  const products = parsed.products.map((p) => {
    const sap = onInvoice.get(p.sapItemCode);
    const before = (p.unitOfMeasure ?? "").toUpperCase();
    const unit = sap ? sap.unit || before : ruleUnit(p.itemName, before, p.category);
    if (unit !== before) { if (sap) byInvoice++; else byRule++; }
    return { code: p.sapItemCode, description: sap?.description ?? p.itemName, barcode: p.sourceData.BARCODE.trim(), group: p.category ?? "", unit };
  });
  const inList = new Set(products.map((p) => p.code));
  products.push(...cat.products.filter((p) => !inList.has(p.code)));
  const byCode = new Map(products.map((p) => [p.code, p]));

  // Selling prices: the invoice first, then the book.
  const price = new Map(cat.prices.filter((p) => p.priceFor === ALL).map((p) => [p.code, p.price]));
  const invoiced = new Set(price.keys());
  const index = indexCatalogue(products.map((p) => ({ id: p.code, code: p.code, name: p.description, unit: p.unit || null })));
  const check: string[][] = [];
  for (const r of reconcileBook(book.rows, index, { codeIsSap: false, allowEquivalents: true })) {
    if (r.outcome === "INVALID" || r.outcome === "DUPLICATE" || !r.price) continue;
    if (r.outcome !== "APPLY" || !r.match?.product) {
      const near = [...(r.match?.product ? [{ code: r.match.product.code, name: r.match.product.name }] : []), ...(r.match?.suggestions ?? [])];
      check.push([String(r.rowNumber), r.name, showPrice(r.price), [...new Set(near.map((s) => `${s.code} ${s.name}`))].slice(0, 4).join(" / "), near.filter((s) => invoiced.has(s.code)).map((s) => s.code)[0] ?? ""]);
      continue;
    }
    const codes = [r.match.product.code, ...r.match.equivalents.map((e) => e.code)];
    const paid = codes.filter((c) => invoiced.has(c)).map((c) => price.get(c)!);
    if (paid.some((p) => !pricesEqual(p, paid[0]!))) continue; // SAP sells these duplicates at different prices: only the invoiced ones are priced
    for (const c of codes) if (!price.has(c)) price.set(c, paid[0] ?? r.price);
  }
  const selling = [...price].sort(([a], [b]) => a.localeCompare(b)).map(([code, p]) => [code, byCode.get(code)!.description, byCode.get(code)!.unit, showPrice(p)]);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "products-import.csv"), productsCsv(products));
  const plain = (rows: string[][]) => rows.map((r) => `${r.map((c) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")}\r\n`).join("");
  writeFileSync(join(out, "selling-prices-import.csv"), plain([["CODE", "ITEM DESCRIPTION", "UNIT", "SELLING PRICE"], ...selling]));
  writeFileSync(join(out, "selling-prices-check.csv"), toCsv(["BOOK ROW", "BOOK NAME", "BOOK PRICE", "CLOSEST SAP PRODUCTS", "ALREADY PRICED FROM AN INVOICE"], check));

  // Read the price file back the way the Prices page does.
  const back = await readPriceBook(readFileSync(join(out, "selling-prices-import.csv")), "selling-prices-import.csv");
  if (!back.ok) throw new Error(back.message);
  const bad = reconcileBook(back.rows, index, { codeIsSap: back.layout.codeIsSap, allowEquivalents: true }).filter((r) => r.outcome !== "APPLY");
  console.log(`${products.length} products; units corrected: ${byInvoice} from invoices, ${byRule} from the description.`);
  console.log(`${selling.length} selling prices: ${invoiced.size} from invoices, ${selling.length - invoiced.size} from the book. ${check.length} book rows to check.`);
  console.log(`Rows the Prices page would hold: ${bad.length}`);
  for (const b of bad) console.log(`  ${sapCode(b.code ?? "")} ${b.name}: ${b.outcome} ${b.match?.reasons.join("; ")}`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
