/**
 * Loads buying costs from the SAP "average cost by item" list (ItemCode, Description, Avg_Cost), matching on the
 * SAP item code EXACTLY (never by name). Dry run by default.
 *
 *   npx tsx --conditions=react-server scripts/load-sap-costs.ts business-data/prices/sap-avg-costs.csv
 *   npx tsx --conditions=react-server scripts/load-sap-costs.ts business-data/prices/sap-avg-costs.csv --confirm
 *
 * Options: --from 2026-12-15       date the costs apply from (default today, Harare)
 *          --replace-existing      also add a NEWER cost for products that already have one
 *                                  (default: only products with no buying cost, so reviewed costs are kept)
 *
 * A cost is never overwritten: a new cost is a newer dated entry. The unit is the product's own unit, else the
 * unit its name states, else EA; the dry run lists every row whose unit is not the product's own so it can be checked.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { readSapCosts, rowsToRecords } from "@/lib/pricing/sap-cost-core";
import { unitFromName } from "@/lib/pricing/sheet-match-core";

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const file = process.argv[2];
  if (!file || file.startsWith("--")) throw new Error("Give the CSV file: scripts/load-sap-costs.ts business-data/prices/sap-avg-costs.csv");
  const { rows, skipped } = readSapCosts(rowsToRecords(parseCsvRecords(stripBom(readFileSync(file, "utf8")))));
  console.log(`${file}: ${rows.length} usable row(s), ${skipped.length} skipped.`);
  for (const s of skipped.slice(0, 40)) console.log(`  skipped line ${s.line} ${s.code}: ${s.reason}`);
  if (skipped.length > 40) console.log(`  ...and ${skipped.length - 40} more skipped`);

  const { prisma } = await import("@/lib/prisma");
  const { addBuyingCost, businessToday, COST_CURRENCY, isRealDate } = await import("@/lib/pricing/price-admin");
  const from = arg("from") ?? businessToday();
  if (!isRealDate(from)) throw new Error("--from must be a date such as 2026-12-15.");
  const replace = flag("replace-existing");
  const confirm = flag("confirm");
  const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
  if (!actor) throw new Error("No active administrator to record these costs under.");

  let added = 0, kept = 0, notFound = 0, failed = 0;
  const unitNotes: string[] = [];
  for (const r of rows) {
    const product = await prisma.product.findFirst({ where: { sapItemCode: r.code, status: "ACTIVE", isDemo: false }, select: { id: true, itemName: true, unitOfMeasure: true } });
    if (!product) { notFound += 1; console.log(`  NOT FOUND  ${r.code}  ${r.name}`); continue; }
    const has = await prisma.productCost.count({ where: { productId: product.id, currency: COST_CURRENCY } });
    if (has > 0 && !replace) { kept += 1; continue; }
    const own = product.unitOfMeasure?.trim().toUpperCase() || null;
    const unit = own ?? unitFromName(product.itemName) ?? "EA";
    if (!own) unitNotes.push(`  ${r.code}  ${product.itemName}  -> ${r.cost} per ${unit} (product has no unit set)`);
    if (!confirm) { added += 1; continue; }
    const res = await addBuyingCost({ productId: product.id, unitCost: r.cost, effectiveFrom: from, note: "From SAP average cost list (2026-12-15)." }, actor.id);
    if (res.ok) added += 1; else { failed += 1; console.log(`  FAILED  ${r.code} ${product.itemName}: ${res.message}`); }
  }
  console.log(unitNotes.length ? `\nUnits taken from the name or defaulted (check these):\n${unitNotes.join("\n")}` : "");
  console.log(`\n${confirm ? "SAVED" : "DRY RUN (nothing saved)"}: ${added} cost(s) ${confirm ? "added" : "would be added"}, ${kept} product(s) already had a cost and were left alone, ${notFound} code(s) not found, ${failed} failed. Recorded under ${actor.email}, effective ${from}.`);
  if (!confirm) console.log("Add --confirm to save.");
  await prisma.$disconnect();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
