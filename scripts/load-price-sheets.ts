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
import { readPriceSheet } from "@/lib/pricing/sheet-file";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const csv = (cells: (string | number | null)[]) => cells.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",");

async function load(kind: "selling" | "buying", file: string, target: SheetTarget, from: string, confirm: boolean, actorId: string, out: string) {
  const sheet = await readPriceSheet(readFileSync(file), basename(file));
  if (!sheet.ok) throw new Error(`${file}: ${sheet.message}`);
  const plan = await planSheet(sheet.rows, target);
  const sure = plan.rows.filter((r: PlannedRow) => r.status === "MATCHED" && r.productId);
  console.log(`\n${kind.toUpperCase()}  ${basename(file)}`);
  console.log(`  rows read ${sheet.rows.length} | left out ${sheet.problems.length} | matched ${plan.counts.MATCHED} | suggested ${plan.counts.SUGGESTED} | need a choice ${plan.counts.CHOOSE}`);
  let result: { created: number; changed: number; unchanged: number; failed: number; failures: string[] } = { created: 0, changed: 0, unchanged: 0, failed: 0, failures: [] };
  if (confirm && sure.length > 0 && target.kind === "SELLING") {
    const list = await prisma.priceList.findUnique({ where: { id: target.priceListId }, select: { id: true } });
    if (!list) throw new Error("Price list missing.");
  }
  if (confirm && sure.length > 0) {
    const applied = await applySheet({ target, effectiveFrom: from, saveAliases: false, rows: sure.map((r) => ({ name: r.name, price: r.price, productId: r.productId! })) }, actorId);
    if (!applied.ok) throw new Error(applied.message);
    result = { created: applied.created, changed: applied.changed, unchanged: applied.unchanged, failed: applied.failed, failures: applied.outcomes.filter((o) => o.status === "FAILED").map((o) => `${o.name}: ${o.message ?? "not saved"}`) };
    console.log(`  saved: added ${result.created}, changed ${result.changed}, already the same ${result.unchanged}, not saved ${result.failed}`);
  } else {
    console.log(`  ${confirm ? "nothing certain to save" : `would save ${sure.length} certain rows (dry run)`}`);
  }
  const review = plan.rows.filter((r) => r.status !== "MATCHED");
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
