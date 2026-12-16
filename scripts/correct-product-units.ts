/**
 * Milestone 30b -- corrects product units that the SAP file got wrong (a fixed-size
 * pack marked KG, a per-kg item marked EA). The normal product import only FILLS empty
 * units and never overwrites one, so wrong units need this.
 *
 *   DRY RUN (default, changes nothing):
 *     npx tsx --conditions=react-server scripts/correct-product-units.ts
 *   SAVE:
 *     npx tsx --conditions=react-server scripts/correct-product-units.ts --confirm
 *   Other file:  --file path\to\corrections.csv   (default scripts/data/product-unit-corrections.csv)
 *
 * Safe rules: a product changes only if it still holds exactly the OLD unit in the file;
 * every change is audited (PRODUCT_UNIT_CORRECTED); selling prices, costs and orders are not touched;
 * safe to run twice. The dry run lists how many changed products have a buying cost entered
 * in another unit - those costs then show as "unit differs" until a cost is entered in the new unit.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { prisma } from "@/lib/prisma";
import { parseUnitCorrections, planUnitCorrections, type ProductUnitState } from "@/lib/products/unit-corrections-core";

async function main() {
  const confirm = process.argv.includes("--confirm");
  const fileFlag = process.argv.indexOf("--file");
  const file = fileFlag >= 0 ? process.argv[fileFlag + 1] : "scripts/data/product-unit-corrections.csv";
  const parsed = parseUnitCorrections(readFileSync(file, "utf8"));
  if (parsed.errors.length > 0) {
    parsed.errors.slice(0, 20).forEach((e) => console.log(`  ${e}`));
    throw new Error(`The corrections file has ${parsed.errors.length} problem(s). Nothing was changed.`);
  }
  const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
  if (!actor) throw new Error("No active administrator found to record as the actor.");
  console.log(`${confirm ? "SAVING" : "DRY RUN (nothing is saved; add --confirm to save)"} - recorded as ${actor.email}; ${parsed.rows.length} corrections in the file`);

  const found = await prisma.product.findMany({ where: { sapItemCode: { in: parsed.rows.map((r) => r.code) } }, select: { id: true, sapItemCode: true, unitOfMeasure: true, costs: { where: { currency: "USD" }, select: { unitOfMeasure: true } } } });
  const products = new Map<string, ProductUnitState>(found.map((p) => [p.sapItemCode, { id: p.id, code: p.sapItemCode, unit: p.unitOfMeasure, costUnits: [...new Set(p.costs.map((c) => c.unitOfMeasure))] }]));
  const plan = planUnitCorrections(parsed.rows, products);
  const costFlag = plan.apply.filter((a) => a.costsLeftInOtherUnit);
  console.log(`  would change ${plan.apply.length}; already correct ${plan.alreadyCorrect.length}; product holds a different unit (left alone) ${plan.differs.length}; code not found ${plan.notFound.length}`);
  console.log(`  of the changes, ${costFlag.length} have a buying cost in another unit (they will show "unit differs" until a cost in the new unit is entered)`);
  plan.differs.slice(0, 10).forEach((d) => console.log(`    ${d.code}: has ${d.found ?? "no unit"}, file expected ${d.expected}`));
  if (!confirm) return void console.log("Run again with --confirm to save.");

  // No interactive transaction: on the hosted database a long one times out. Each update is one guarded statement
  // (only the old unit changes), and the audit rows for a batch are written in one insert right after it. Safe to re-run.
  let done = 0;
  for (let i = 0; i < plan.apply.length; i += 25) {
    const batch = plan.apply.slice(i, i + 25);
    const results = await Promise.all(batch.map((a) => prisma.product.updateMany({ where: { id: a.id, unitOfMeasure: a.from }, data: { unitOfMeasure: a.to } })));
    const changed = batch.filter((_, k) => results[k].count === 1);
    if (changed.length > 0) {
      await prisma.auditEvent.createMany({ data: changed.map((a) => ({ actorId: actor.id, action: "PRODUCT_UNIT_CORRECTED", entityType: "Product", entityId: a.id, beforeData: { unitOfMeasure: a.from }, afterData: { sapItemCode: a.code, unitOfMeasure: a.to, via: "correct-product-units script" } })) });
    }
    done += changed.length;
    if ((i / 25) % 4 === 3) console.log(`  ... ${done} corrected so far`);
  }
  console.log(`Done: ${done} product units corrected.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
