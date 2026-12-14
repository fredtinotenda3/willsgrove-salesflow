/**
 * READ-ONLY. Shows where the "Significant lost demand" alerts on the
 * Directors page come from: every confirmed lost-sale record, grouped by the
 * order it belongs to. Changes nothing.
 *
 *   npx tsx --conditions=react-server scripts/report-lost-sales.ts
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

async function main() {
  const rows = await prisma.lostSaleRecord.findMany({
    select: {
      quantity: true,
      reason: true,
      confirmedAt: true,
      unfulfilledDemand: { select: { isDemo: true, sapItemCodeSnapshot: true, productDescriptionSnapshot: true, order: { select: { reference: true, status: true, createdAt: true, customer: { select: { name: true } } } } } },
    },
    orderBy: { confirmedAt: "asc" },
  });
  console.log(`Database: ${new URL(process.env.DATABASE_URL ?? "postgresql://unknown/").host}`);
  console.log(`Confirmed lost-sale records: ${rows.length}`);
  const byOrder = new Map<string, { status: string; customer: string; created: string; demo: boolean; confirmed: string[]; qty: number; records: number; items: Map<string, number> }>();
  for (const r of rows) {
    const o = r.unfulfilledDemand.order;
    const e = byOrder.get(o.reference) ?? { status: o.status, customer: o.customer?.name ?? "", created: o.createdAt.toISOString().slice(0, 16).replace("T", " "), demo: r.unfulfilledDemand.isDemo, confirmed: [] as string[], qty: 0, records: 0, items: new Map<string, number>() };
    e.records += 1;
    e.qty += Number(r.quantity);
    e.confirmed.push(r.confirmedAt.toISOString().slice(0, 16).replace("T", " "));
    const item = r.unfulfilledDemand.sapItemCodeSnapshot ?? "UNKNOWN_ITEM";
    e.items.set(item, (e.items.get(item) ?? 0) + Number(r.quantity));
    byOrder.set(o.reference, e);
  }
  for (const [ref, e] of byOrder) {
    console.log(`\n${ref}  ${e.status}  ${e.customer}  order created ${e.created}${e.demo ? "  [DEMO]" : ""}`);
    console.log(`  ${e.records} records, ${e.qty} units, confirmed ${e.confirmed[0]} .. ${e.confirmed[e.confirmed.length - 1]}`);
    console.log(`  top items: ${[...e.items.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
