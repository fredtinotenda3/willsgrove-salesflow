/**
 * Milestone 34 -- sets each product's unit to the unit word at the END of its description (the business rule):
 * "Apple Top Red Per Kg" -> KG, "Apples Fuji Mk4 18Kg Box" -> BOX, "Cabbage Red Head" -> HEAD, "Oranges 2Kg Net" -> NET,
 * "Apples G/Smith 8 X 1.5Kg Econo" -> BOX, "Apples Fuji 1.5Kg" -> EA (one pack).
 *
 *   DRY RUN (default):  npx tsx --conditions=react-server scripts/fix-product-units.ts
 *   SAVE:               npx tsx --conditions=react-server scripts/fix-product-units.ts --confirm
 *
 * Only changes that matter for costing are made (KG vs pack vs box, HEAD/BUNCH/NET...); pack synonyms (EA, PKT, PNT)
 * are left alone. A description with no unit word at its end is left alone. Selling prices, costs and orders are not
 * touched; every change is audited (PRODUCT_UNIT_CORRECTED). Afterwards, re-import the Buying Costs book so each
 * Avg_Cost is stored in the corrected unit (see M34-COMMANDS.txt). Safe to run again.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planEndUnitFixes } from "@/lib/products/end-unit";
import { costUnitMatches } from "@/lib/costs/line-cost-math";

async function main() {
  const confirm = process.argv.includes("--confirm");
  const { prisma } = await import("@/lib/prisma");
  try {
    const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
    if (!actor) throw new Error("No active administrator to record the changes under.");
    const products = await prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } });
    const plan = planEndUnitFixes(products.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure })), costUnitMatches);
    const out = join("business-data", "prices", `unit-fixes-${new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Harare" })}.csv`);
    mkdirSync(join("business-data", "prices"), { recursive: true });
    writeFileSync(out, ["CODE,DESCRIPTION,OLD UNIT,NEW UNIT", ...plan.fixes.map((f) => [f.code, f.name, f.from ?? "", f.to].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(","))].join("\n") + "\n");
    console.log(`${confirm ? "SAVING" : "DRY RUN (nothing saved; add --confirm)"} -- ${products.length} active products`);
    console.log(`  unit to change ........ ${plan.fixes.length}`);
    console.log(`  already right ......... ${plan.alreadyRight}`);
    console.log(`  no unit word at end ... ${plan.unknown} (left as they are)`);
    for (const f of plan.fixes.slice(0, 40)) console.log(`  ${f.code.padEnd(7)} ${f.name.slice(0, 44).padEnd(44)} ${String(f.from ?? "-").padEnd(6)} -> ${f.to}`);
    if (plan.fixes.length > 40) console.log(`  ...and ${plan.fixes.length - 40} more (all in ${out})`);
    console.log(`List: ${out}`);
    if (!confirm || plan.fixes.length === 0) return;
    const byUnit = new Map<string, string[]>();
    for (const f of plan.fixes) byUnit.set(f.to, [...(byUnit.get(f.to) ?? []), f.id]);
    await prisma.$transaction(async (tx) => {
      for (const [unit, ids] of byUnit) await tx.product.updateMany({ where: { id: { in: ids } }, data: { unitOfMeasure: unit } });
      await tx.auditEvent.createMany({ data: plan.fixes.map((f) => ({ actorId: actor.id, action: "PRODUCT_UNIT_CORRECTED", entityType: "Product", entityId: f.id, beforeData: { unitOfMeasure: f.from }, afterData: { unitOfMeasure: f.to, rule: "end unit of the description", source: "scripts/fix-product-units.ts" } })) });
    }, { timeout: 120_000, maxWait: 15_000 });
    console.log(`SAVED: ${plan.fixes.length} product unit(s) corrected under ${actor.email}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
