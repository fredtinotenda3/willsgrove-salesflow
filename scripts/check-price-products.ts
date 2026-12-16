/**
 * Read-only check of what the Prices page lists. Changes nothing.
 *   npx tsx --conditions=react-server scripts/check-price-products.ts
 * Both tabs list every ACTIVE, non-demo product; this prints how many that is and how many have a unit.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

async function main() {
  const [all, listed, noUnit, inactive, demo, byUnit, sample] = await Promise.all([
    prisma.product.count(),
    prisma.product.count({ where: { status: "ACTIVE", isDemo: false } }),
    prisma.product.count({ where: { status: "ACTIVE", isDemo: false, OR: [{ unitOfMeasure: null }, { unitOfMeasure: "" }] } }),
    prisma.product.count({ where: { status: { not: "ACTIVE" } } }),
    prisma.product.count({ where: { isDemo: true } }),
    prisma.product.groupBy({ by: ["unitOfMeasure"], where: { status: "ACTIVE", isDemo: false }, _count: { _all: true }, orderBy: { _count: { unitOfMeasure: "desc" } } }),
    prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false, itemName: { contains: "apple", mode: "insensitive" } }, select: { sapItemCode: true, itemName: true, unitOfMeasure: true }, orderBy: { itemName: "asc" }, take: 8 }),
  ]);
  console.log(`Products in the database: ${all}`);
  console.log(`Listed on BOTH Prices tabs (active, not demo): ${listed}`);
  console.log(`  of those with no unit: ${noUnit}`);
  console.log(`Not listed: ${inactive} inactive, ${demo} demo`);
  console.log("Units:", byUnit.map((u) => `${u.unitOfMeasure ?? "(none)"} ${u._count._all}`).join(", "));
  console.log('Search "apple" would show (first 8):');
  sample.forEach((p) => console.log(`  ${p.sapItemCode}  ${p.itemName}  [${p.unitOfMeasure ?? "no unit"}]`));
}

main()
  .catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
