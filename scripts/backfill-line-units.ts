/**
 * Milestone 30e -- fills the unit on order lines that were saved with a BLANK unit, from the unit of
 * the product the line is linked to. A unit a person typed is never changed: lines whose unit
 * differs from the product's are only listed in line-unit-mismatches.csv for review.
 *
 *   DRY RUN (default, changes nothing):
 *     npx tsx --conditions=react-server scripts/backfill-line-units.ts
 *   SAVE:
 *     npx tsx --conditions=react-server scripts/backfill-line-units.ts --confirm
 *   Only some orders:  --order ORD-20261215-D0E49266 --order ...   (repeatable)
 *
 * Afterwards run the cost backfill so these lines pick up their buying cost:
 *     npm run db:backfill-line-costs            (dry run)   then   -- --confirm
 * Safe to run twice. Each filled line is audited (ORDER_LINE_UNIT_FILLED).
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
import { prisma } from "@/lib/prisma";
import { decideLineUnit } from "@/lib/orders/line-unit-backfill-core";

const csv = (v: string) => `"${v.replace(/"/g, '""')}"`;

async function main() {
  const confirm = process.argv.includes("--confirm");
  const refs: string[] = [];
  process.argv.forEach((arg, i) => {
    if (arg === "--order" && process.argv[i + 1]) refs.push(process.argv[i + 1].trim().toUpperCase());
  });
  const actor = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, email: true } });
  if (!actor) throw new Error("No active administrator found to record as the actor.");
  console.log(`${confirm ? "SAVING" : "DRY RUN (nothing is saved; add --confirm to save)"} - recorded as ${actor.email}`);

  const lines = await prisma.orderLine.findMany({
    where: { isDemo: false, productId: { not: null }, ...(refs.length > 0 ? { order: { reference: { in: refs } } } : {}) },
    select: { id: true, requestedUnitCode: true, originalProductDescription: true, order: { select: { reference: true } }, product: { select: { sapItemCode: true, unitOfMeasure: true } } },
  });

  const counts = { FILL: 0, OK: 0, MISMATCH: 0, PRODUCT_HAS_NO_UNIT: 0 };
  const toFill: { id: string; was: string; unit: string; ref: string; code: string }[] = [];
  const mismatches: string[] = ["ORDER,PRODUCT CODE,PO DESCRIPTION,UNIT ON LINE,UNIT ON PRODUCT"];
  const noUnit = new Set<string>();
  for (const l of lines) {
    const productUnit = l.product?.unitOfMeasure ?? null;
    const d = decideLineUnit({ lineUnit: l.requestedUnitCode, productUnit });
    counts[d] += 1;
    if (d === "FILL" && l.product) toFill.push({ id: l.id, was: l.requestedUnitCode, unit: productUnit!.trim().toUpperCase(), ref: l.order.reference, code: l.product.sapItemCode });
    if (d === "MISMATCH" && l.product) mismatches.push([l.order.reference, l.product.sapItemCode, csv(l.originalProductDescription), l.requestedUnitCode.trim(), (productUnit ?? "").trim()].join(","));
    if (d === "PRODUCT_HAS_NO_UNIT" && l.product) noUnit.add(l.product.sapItemCode);
  }
  writeFileSync("line-unit-mismatches.csv", mismatches.join("\n") + "\n", "utf8");
  console.log(`  linked order lines checked: ${lines.length}`);
  console.log(`  blank unit, will be filled from the product: ${counts.FILL}`);
  console.log(`  already the product's unit: ${counts.OK}`);
  console.log(`  a different unit was typed (left as typed, listed in line-unit-mismatches.csv): ${counts.MISMATCH}`);
  console.log(`  product has no unit, so nothing to copy: ${counts.PRODUCT_HAS_NO_UNIT} lines on ${noUnit.size} products`);
  if (!confirm) return void console.log("Run again with --confirm to save.");

  let done = 0;
  for (let i = 0; i < toFill.length; i += 25) {
    const batch = toFill.slice(i, i + 25);
    const results = await Promise.all(batch.map((b) => prisma.orderLine.updateMany({ where: { id: b.id, requestedUnitCode: b.was }, data: { requestedUnitCode: b.unit } })));
    const changed = batch.filter((_, k) => results[k].count === 1);
    if (changed.length > 0) {
      await prisma.auditEvent.createMany({ data: changed.map((b) => ({ actorId: actor.id, action: "ORDER_LINE_UNIT_FILLED", entityType: "OrderLine", entityId: b.id, afterData: { order: b.ref, sapItemCode: b.code, requestedUnitCode: b.unit, via: "backfill-line-units script" } })) });
    }
    done += changed.length;
  }
  console.log(`Done: ${done} line units filled.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
