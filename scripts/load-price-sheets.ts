/**
 * Milestone 20 -- loads the two price sheets through the same code the
 * Prices screen uses, and writes review files for everything it did not load.
 *
 *   DRY RUN (default, changes nothing, still writes the review files):
 *     npm run db:load-price-sheets -- --selling "C:\path\TM-OK-BHOLA-PRICES.xlsx" --buying "C:\path\PURCHASING_PRICES.xlsx"
 *   SAVE:
 *     add --confirm
 *   Options:
 *     --list-code TM-OK-BHOLA   selling price list to load into (created, USD, if missing)
 *     --list-name "TM / OK / Bhola retail prices"
 *     --from 2026-12-14         date the prices apply from (default: today, Harare)
 *     --out business-data/prices   where the review files go
 *     --map <file.csv>             a reviewed list SHEET_NAME,PRODUCT_CODE for rows that were not certain
 *     --use-sold-products          also accept the one close product that has been sold before or already has a cost
 *
 * Saved rows (certain + --map) are remembered as confirmed names, so the Prices
 * screen's "Import a price sheet" shows them as Matched next time. Guesses from
 * --use-sold-products are never remembered.
 *
 * Only rows whose product is certain are loaded: a name identical to a
 * product's name, or a name confirmed earlier on the Prices screen. Suggested
 * and unmatched rows are NOT loaded; they are written to *-needs-review.csv
 * (with the closest products) to finish on the Prices screen with "Import a
 * price sheet", where each is accepted or corrected by a person. Rows with a
 * price of zero or no price are listed in the report and never loaded.
 * Re-running is safe: an unchanged price is left alone.
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { prisma } from "@/lib/prisma";
import { applySheet, businessToday, isRealDate, planSheet, type PlannedRow, type SheetTarget } from "@/lib/pricing/price-admin";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { readPriceSheet } from "@/lib/pricing/sheet-file";
import { pickSoldCandidate } from "@/lib/pricing/sheet-match-core";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const csv = (cells: (string | number | null)[]) => cells.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",");

async function load(kind: "selling" | "buying", file: string, target: SheetTarget, from: string, confirm: boolean, actorId: string, out: string) {
  const sheet = await readPriceSheet(readFileSync(file), basename(file));
  if (!sheet.ok) throw new Error(`${file}: ${sheet.message}`);
  const plan = await planSheet(sheet.rows, target);
  const sure = plan.rows.filter((r: PlannedRow) => r.status === "MATCHED" && r.productId).map((r: PlannedRow) => ({ name: r.name, price: r.price, productId: r.productId as string }));
  if (process.argv.includes("--use-sold-products")) {
    // Rows that were not certain: take the one close candidate that has been sold before or already has a cost.
    const ids = [...new Set(plan.rows.filter((r) => r.status !== "MATCHED").flatMap((r) => r.candidates.map((c) => c.productId)))];
    const sold = new Set((await prisma.product.findMany({ where: { id: { in: ids }, OR: [{ orderLines: { some: {} } }, { costs: { some: {} } }] }, select: { id: true } })).map((p) => p.id));
    const taken = new Set(sure.map((r) => r.productId));
    let added = 0;
    for (const r of plan.rows.filter((x) => x.status !== "MATCHED")) {
      const pick = pickSoldCandidate(r.candidates, sold);
      if (!pick || taken.has(pick.productId)) continue;
      taken.add(pick.productId);
      sure.push({ name: r.name, price: r.price, productId: pick.productId });
      added += 1;
      console.log(`  sold-product match: ${r.name} -> ${pick.name} (${pick.code})`);
    }
    console.log(`  ${added} more rows matched to a product that has been sold before`);
  }
  console.log(`\n${kind.toUpperCase()}  ${basename(file)}`);
  console.log(`  rows read ${sheet.rows.length} | left out ${sheet.problems.length} | matched ${plan.counts.MATCHED} | suggested ${plan.counts.SUGGESTED} | need a choice ${plan.counts.CHOOSE}`);
  const mapFile = arg("map");
  if (mapFile) {
    // A reviewed list: SHEET_NAME,PRODUCT_CODE. Applies only to rows that were not certain.
    const wanted = new Map(parseCsvRecords(stripBom(readFileSync(mapFile, "utf8"))).slice(1).filter((r) => r[0] && r[1]).map((r) => [r[0].trim().toUpperCase(), r[1].trim()] as const));
    for (const r of plan.rows.filter((x) => x.status !== "MATCHED" && !sure.some((m) => m.name === x.name))) {
      const code = wanted.get(r.name.trim().toUpperCase());
      if (!code) continue;
      const product = await prisma.product.findFirst({ where: { sapItemCode: code, status: "ACTIVE", isDemo: false }, select: { id: true, itemName: true } });
      if (!product) { console.log(`  map: no active product ${code} for ${r.name}`); continue; }
      sure.push({ name: r.name, price: r.price, productId: product.id });
      console.log(`  mapped: ${r.name} -> ${product.itemName} (${code})`);
    }
  }
  // Two sheet rows can resolve to the same product (e.g. LETTUCE and LETTUCE PNT). The first row wins; the other is listed, never silently dropped.
  const firstFor = new Map<string, string>();
  for (let i = 0; i < sure.length; ) {
    const row = sure[i];
    const keeper = firstFor.get(row.productId);
    if (keeper === undefined) { firstFor.set(row.productId, row.name); i += 1; continue; }
    console.log(`  duplicate product: "${row.name}" ${row.price} points to the same product as "${keeper}"; kept "${keeper}" only - choose for "${row.name}" on the Prices screen`);
    sure.splice(i, 1);
  }
  let result: { created: number; changed: number; unchanged: number; failed: number; failures: string[] } = { created: 0, changed: 0, unchanged: 0, failed: 0, failures: [] };
  if (confirm && sure.length > 0 && target.kind === "SELLING") {
    const list = await prisma.priceList.findUnique({ where: { id: target.priceListId }, select: { id: true } });
    if (!list) throw new Error("Price list missing.");
  }
  if (confirm && sure.length > 0) {
    const applied = await applySheet({ target, effectiveFrom: from, saveAliases: !process.argv.includes("--use-sold-products"), rows: sure }, actorId);
    if (!applied.ok) throw new Error(applied.message);
    result = { created: applied.created, changed: applied.changed, unchanged: applied.unchanged, failed: applied.failed, failures: applied.outcomes.filter((o) => o.status === "FAILED").map((o) => `${o.name}: ${o.message ?? "not saved"}`) };
    console.log(`  saved: added ${result.created}, changed ${result.changed}, already the same ${result.unchanged}, not saved ${result.failed}`);
  } else {
    console.log(`  ${confirm ? "nothing certain to save" : `would save ${sure.length} rows (dry run)`}`);
  }
  const taken = new Set(sure.map((r) => r.name));
  const review = plan.rows.filter((r) => r.status !== "MATCHED" && !taken.has(r.name));
  if (review.length > 0) {
    console.log(`  STILL TO CHOOSE (${review.length}): sheet row -> closest products`);
    for (const r of review) console.log(`    ${r.name} ${r.price} -> ${r.candidates.slice(0, 3).map((c) => `${c.name} (${c.code})`).join(" | ") || "no close product"}`);
  }
  writeFileSync(join(out, `${kind}-needs-review.csv`), ["SHEET_NAME,SHEET_PRICE,STATUS,SUGGESTION_1,SUGGESTION_1_CODE,SUGGESTION_2,SUGGESTION_2_CODE,SUGGESTION_3,SUGGESTION_3_CODE", ...review.map((r) => csv([r.name, r.price, r.status === "SUGGESTED" ? "SUGGESTED" : "CHOOSE", ...[0, 1, 2].flatMap((i) => [r.candidates[i]?.name ?? "", r.candidates[i]?.code ?? ""])]))].join("\r\n") + "\r\n");
  writeFileSync(join(out, `${kind}-clean.csv`), ["PRODUCT_NAME,UNIT_PRICE", ...sheet.rows.map((r) => csv([r.name, r.price]))].join("\r\n") + "\r\n");
  const lines = [`# ${kind} sheet: ${basename(file)}`, `Rows loaded from sheet: ${sheet.rows.length}`, `Left out of the sheet (zero or missing price, duplicates): ${sheet.problems.length}`, ...sheet.problems.map((p) => `  - row ${p.rowNumber}: ${p.message}`), `Matched for certain: ${plan.counts.MATCHED}`, `Suggested (needs a person to accept): ${plan.counts.SUGGESTED}`, `Needs a choice: ${plan.counts.CHOOSE}`, ...result.failures.map((f) => `  - not saved: ${f}`)];
  return lines.join("\n");
}

async function main() {
  const confirm = process.argv.includes("--confirm");
  const sellingFile = arg("selling");
  const buyingFile = arg("buying");
  if (!sellingFile && !buyingFile) throw new Error('Give at least one of --selling "<file>" or --buying "<file>".');
  const from = arg("from") ?? businessToday();
  if (!isRealDate(from)) throw new Error("--from must be a date like 2026-12-14.");
  const out = arg("out") ?? "business-data/prices";
  mkdirSync(out, { recursive: true });
  const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
  if (!actor) throw new Error("No active administrator found to record as the author.");
  console.log(`${confirm ? "SAVING" : "DRY RUN (nothing is saved; add --confirm to save)"} - prices apply from ${from} - recorded as ${actor.email}`);
  const reports: string[] = [];
  if (sellingFile) {
    const code = (arg("list-code") ?? "TM-OK-BHOLA").trim().toUpperCase();
    const name = arg("list-name") ?? "TM / OK / Bhola retail prices";
    let list = await prisma.priceList.findUnique({ where: { code }, select: { id: true, currencyCode: true } });
    if (list && list.currencyCode !== "USD") throw new Error(`Price list ${code} is not in USD.`);
    if (!list) {
      console.log(`  price list ${code} ${confirm ? "created" : "would be created"} (USD)`);
      if (confirm) {
        list = await prisma.priceList.create({ data: { code, name, currencyCode: "USD", isDemo: false }, select: { id: true, currencyCode: true } });
        await prisma.auditEvent.create({ data: { actorId: actor.id, action: "PRICE_LIST_CREATE", entityType: "PriceList", entityId: list.id, afterData: { code, name, currencyCode: "USD", source: "load-price-sheets script" } } });
      }
    }
    reports.push(await load("selling", sellingFile, { kind: "SELLING", priceListId: list?.id ?? "dry-run" }, from, confirm, actor.id, out));
  }
  if (buyingFile) reports.push(await load("buying", buyingFile, { kind: "BUYING" }, from, confirm, actor.id, out));
  writeFileSync(join(out, "load-report.txt"), reports.join("\n\n") + "\n");
  console.log(`\nReview files written to ${out}. Finish the unmatched rows on the Prices screen (Import a price sheet).`);
  if (!confirm) console.log("Dry run finished. Run again with --confirm to save.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
