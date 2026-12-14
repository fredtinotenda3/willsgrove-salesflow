/**
 * Milestone 21 -- gives orders created BEFORE the cost columns existed a
 * frozen buying cost on each line, taken from Prices -> Buying costs.
 *
 *   DRY RUN (default, changes nothing):
 *     npm run db:backfill-line-costs
 *   SAVE:
 *     npm run db:backfill-line-costs -- --confirm
 *   Only some orders:  --order ORD-20261214-4299BFA0 --order ORD-...   (repeatable)
 *   Who is recorded:   --actor you@example.com (default: first active administrator)
 *
 * Rules (the same as a new order):
 *  - only lines with no cost yet are touched; a cost already on a line (typed
 *    or looked up) is never overwritten
 *  - the cost in force TODAY, in the order's own currency, and only when the
 *    cost is in the line's own unit (a per-KG cost never goes on an EA line)
 *  - lines with no product, no cost on file, or a different unit are left empty
 *    and counted, never guessed
 *  - safe to run twice: the second run finds nothing left to do
 */
import "dotenv/config";
import { prisma } from "@/lib/prisma";
import { costForLine, resolveProductCosts } from "@/lib/order-cost-resolution";

async function main() {
  const confirm = process.argv.includes("--confirm");
  const refs: string[] = [];
  const actorFlag = process.argv.indexOf("--actor");
  const actorEmail = actorFlag >= 0 ? process.argv[actorFlag + 1]?.trim().toLowerCase() : undefined;
  process.argv.forEach((arg, i) => {
    if (arg === "--order" && process.argv[i + 1]) refs.push(process.argv[i + 1].trim().toUpperCase());
  });

  const actor = await prisma.user.findFirst({
    where: actorEmail ? { email: actorEmail, status: "ACTIVE" } : { role: "ADMINISTRATOR", status: "ACTIVE" },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true },
  });
  if (!actor) throw new Error(actorEmail ? `No active user with email ${actorEmail}.` : "No active administrator found to record as the actor.");
  console.log(`${confirm ? "SAVING" : "DRY RUN (nothing is saved; add --confirm to save)"} - recorded as ${actor.email}`);

  const orders = await prisma.customerOrder.findMany({
    where: { isDemo: false, ...(refs.length > 0 ? { reference: { in: refs } } : {}), lines: { some: { unitCost: null, productId: { not: null } } } },
    orderBy: { createdAt: "asc" },
    select: { id: true, reference: true, currency: true, lines: { where: { unitCost: null }, select: { id: true, productId: true, requestedUnitCode: true } } },
  });
  if (refs.length > 0) {
    const found = new Set(orders.map((o) => o.reference));
    for (const r of refs) if (!found.has(r)) console.log(`  not found, or nothing to do: ${r}`);
  }

  const now = new Date();
  const totals = { orders: 0, costed: 0, noProduct: 0, noCost: 0, otherUnit: 0 };
  for (const order of orders) {
    const productIds = order.lines.flatMap((l) => (l.productId ? [l.productId] : []));
    const costs = await resolveProductCosts(prisma, productIds, order.currency, now);
    const updates: { id: string; unitCost: string }[] = [];
    let noProduct = 0, noCost = 0, otherUnit = 0;
    for (const line of order.lines) {
      if (!line.productId) { noProduct += 1; continue; }
      const found = costForLine(costs, line.productId, line.requestedUnitCode);
      if (found !== null) updates.push({ id: line.id, unitCost: found });
      else if (costs.has(line.productId)) otherUnit += 1;
      else noCost += 1;
    }
    totals.costed += updates.length; totals.noProduct += noProduct; totals.noCost += noCost; totals.otherUnit += otherUnit;
    if (updates.length > 0) totals.orders += 1;
    console.log(`  ${order.reference}: ${confirm ? "costed" : "would cost"} ${updates.length} of ${order.lines.length} lines (no product ${noProduct}, no cost on file ${noCost}, cost in another unit ${otherUnit})`);
    if (!confirm || updates.length === 0) continue;
    await prisma.$transaction(async (tx) => {
      for (const u of updates) {
        // The guard in the WHERE keeps a cost someone typed in the meantime.
        await tx.orderLine.updateMany({ where: { id: u.id, unitCost: null }, data: { unitCost: u.unitCost, unitCostSource: "BUYING_COST" } });
      }
      await tx.auditEvent.create({ data: { actorId: actor.id, action: "ORDER_LINE_COST_BACKFILL", entityType: "CustomerOrder", entityId: order.id, afterData: { linesCosted: updates.length, currency: order.currency, source: "backfill-order-line-costs script" } } });
    }, { maxWait: 15000, timeout: 30000 });
  }
  console.log(`${confirm ? "Done" : "Dry run"}: ${totals.costed} lines on ${totals.orders} orders ${confirm ? "costed" : "would be costed"}. Left empty: no product ${totals.noProduct}, no cost on file ${totals.noCost}, cost in another unit ${totals.otherUnit}.`);
  if (!confirm) console.log("Run again with --confirm to save.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
