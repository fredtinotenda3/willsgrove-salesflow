/**
 * Removes lost-sale records (and the shortage rows and customer decisions
 * behind them) that belong to orders that have NOT been picked. A lost sale
 * can only really come from picking, so on an order still at Received /
 * Draft / Pending verification / Ready for approval / Approved it is test
 * data. Orders that have been picked (or beyond) are listed and left alone,
 * unless you name them with --order.
 *
 *   DRY RUN (default, changes nothing):
 *     npx tsx --conditions=react-server scripts/delete-lost-sales.ts
 *   DELETE (permanent; give the record count the dry run printed):
 *     npx tsx --conditions=react-server scripts/delete-lost-sales.ts --confirm --expect 123
 *   Include a picked order on purpose:  --order ORD-20261214-4299BFA0  (repeatable)
 *
 * Orders, picking sessions, deliveries and invoices are not touched. Only
 * LostSaleRecord, UnfulfilledDemand and CustomerDecisionEvent rows go.
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";

const NOT_PICKED = ["DRAFT", "RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED"];

async function main() {
  const argv = process.argv;
  const confirm = argv.includes("--confirm");
  const expectIdx = argv.indexOf("--expect");
  const expect = expectIdx >= 0 ? Number(argv[expectIdx + 1]) : null;
  const named = argv.flatMap((a, i) => (a === "--order" && argv[i + 1] ? [argv[i + 1].trim().toUpperCase()] : []));

  const demands = await prisma.unfulfilledDemand.findMany({
    select: { id: true, order: { select: { reference: true, status: true } }, _count: { select: { lostSaleRecords: true, decisionEvents: true } } },
    orderBy: { createdAt: "asc" },
  });
  console.log(`Database: ${new URL(process.env.DATABASE_URL ?? "postgresql://unknown/").host}`);
  console.log(`${confirm ? "DELETING" : "DRY RUN (nothing is deleted; add --confirm --expect N to delete)"}`);

  const byOrder = new Map<string, { status: string; demands: string[]; records: number; events: number }>();
  for (const d of demands) {
    const e = byOrder.get(d.order.reference) ?? { status: d.order.status, demands: [], records: 0, events: 0 };
    e.demands.push(d.id);
    e.records += d._count.lostSaleRecords;
    e.events += d._count.decisionEvents;
    byOrder.set(d.order.reference, e);
  }
  const doomed: string[] = [];
  let records = 0;
  let events = 0;
  for (const [ref, e] of byOrder) {
    const take = NOT_PICKED.includes(e.status) || named.includes(ref);
    console.log(`  ${take ? "DELETE" : "keep  "}  ${ref}  ${e.status.padEnd(20)} ${e.demands.length} shortages, ${e.records} lost-sale records, ${e.events} decisions${take ? "" : "  (order has been picked: left alone)"}`);
    if (take) {
      doomed.push(...e.demands);
      records += e.records;
      events += e.events;
    }
  }
  for (const n of named) if (!byOrder.has(n)) console.log(`  not found, or no lost sales: ${n}`);
  console.log(`\n${doomed.length} shortages, ${records} lost-sale records and ${events} customer decisions ${confirm ? "to delete" : "would be deleted"}.`);
  if (!confirm) {
    console.log(`Run again with: --confirm --expect ${records}`);
    return;
  }
  if (expect !== records) {
    console.error(`Stopped: you asked for ${expect ?? "no count"} but ${records} lost-sale records match. Nothing was deleted. Check the list above, then re-run with --expect ${records}.`);
    process.exitCode = 1;
    return;
  }
  if (doomed.length === 0) return;
  await prisma.$transaction(
    async (tx) => {
      await tx.lostSaleRecord.deleteMany({ where: { unfulfilledDemandId: { in: doomed } } });
      await tx.customerDecisionEvent.deleteMany({ where: { unfulfilledDemandId: { in: doomed } } });
      await tx.unfulfilledDemand.updateMany({ where: { supersededByDemandId: { in: doomed } }, data: { supersededByDemandId: null } });
      await tx.unfulfilledDemand.deleteMany({ where: { id: { in: doomed } } });
    },
    { maxWait: 15000, timeout: 60000 }
  );
  console.log(`Done: ${doomed.length} shortages, ${records} lost-sale records and ${events} decisions deleted.`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
