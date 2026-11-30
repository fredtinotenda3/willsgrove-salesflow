/**
 * One-off clean-up: permanently delete specific customer orders (test data)
 * and every record that exists only because of them, so live trading can
 * start from a clean order book.
 *
 *   DRY RUN (default, changes nothing):
 *     npx tsx scripts/delete-test-orders.ts ORD-20261127-F25E2F11 ORD-...
 *   DELETE:
 *     npx tsx scripts/delete-test-orders.ts ORD-20261127-F25E2F11 ORD-... --confirm
 *
 * Uses DIRECT_URL when set (Neon's non-pooled connection is the safe choice
 * for one long transaction), otherwise DATABASE_URL.
 *
 * Deleted with each order (all one transaction -- all or nothing):
 *   order lines, status history, approvals, price decisions, product
 *   verifications, picking sessions + lines, handovers, dispatches,
 *   deliveries, shortages (unfulfilled demand) + customer decisions +
 *   lost-sale records, invoice claims raised against the order (lines,
 *   resolutions, attachments, returns), approval requests,
 *   recommendations, SAP order-sync operations, PO documents attached to
 *   the order + their extraction runs.
 *
 * Kept, only UNLINKED from the deleted order (they are not test-only data):
 *   SAP invoices and invoice lines, credit notes, quotations, inbound
 *   messages, outbound messages, extracted lines from other documents.
 *
 * Never touched: customers, products, price lists, users, audit log (the
 * audit log is append-only by design; this run adds one entry recording
 * what was deleted). Files already uploaded to storage (R2) for these
 * orders are left in the bucket; the app no longer links to them.
 */
import { PrismaClient } from "@prisma/client";

const args = process.argv.slice(2);
const confirm = args.includes("--confirm");
const references = [...new Set(args.filter((a) => !a.startsWith("--")).map((a) => a.trim().toUpperCase()))];

if (references.length === 0) {
  console.error("Usage: npx tsx scripts/delete-test-orders.ts <ORDER-REF> [<ORDER-REF> ...] [--confirm]");
  process.exit(1);
}
if (references.some((r) => !/^ORD-\d{8}-[0-9A-F]{8}$/.test(r))) {
  console.error("Every argument must be an order reference like ORD-20261127-F25E2F11.");
  process.exit(1);
}

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL (or DIRECT_URL) to the database to clean.");
  process.exit(1);
}
const prisma = new PrismaClient({ datasources: { db: { url } } });

const ids = <T extends { id: string }>(rows: T[]) => rows.map((r) => r.id);

async function main() {
  const orders = await prisma.customerOrder.findMany({
    where: { reference: { in: references } },
    select: { id: true, reference: true, status: true, customer: { select: { name: true } } },
  });
  const missing = references.filter((r) => !orders.some((o) => o.reference === r));
  if (missing.length > 0) {
    console.error(`Not found, nothing deleted: ${missing.join(", ")}`);
    process.exit(1);
  }

  console.log(`Database: ${new URL(url!).host}`);
  for (const o of orders) console.log(`  ${o.reference}  ${o.status.padEnd(18)} ${o.customer?.name ?? ""}`);

  const orderIds = ids(orders);
  const lineIds = ids(await prisma.orderLine.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }));
  const dispatchIds = ids(await prisma.dispatchRecord.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }));
  const deliveryIds = ids(await prisma.deliveryRecord.findMany({ where: { dispatchRecordId: { in: dispatchIds } }, select: { id: true } }));
  const deliveryLineIds = ids(await prisma.deliveryLine.findMany({ where: { deliveryRecordId: { in: deliveryIds } }, select: { id: true } }));
  const demandIds = ids(await prisma.unfulfilledDemand.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }));
  const claimIds = ids(
    await prisma.invoiceClaim.findMany({
      where: {
        OR: [
          { orderId: { in: orderIds } },
          { deliveryRecordId: { in: deliveryIds } },
          { lines: { some: { OR: [{ orderLineId: { in: lineIds } }, { deliveryLineId: { in: deliveryLineIds } }] } } },
        ],
      },
      select: { id: true },
    })
  );
  const approvalRequestIds = ids(await prisma.approvalRequest.findMany({ where: { customerOrderId: { in: orderIds } }, select: { id: true } }));
  const recommendationIds = ids(await prisma.decisionRecommendation.findMany({ where: { customerOrderId: { in: orderIds } }, select: { id: true } }));
  const documentIds = ids(await prisma.orderDocument.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }));
  const runIds = ids(await prisma.extractionRun.findMany({ where: { documentId: { in: documentIds } }, select: { id: true } }));

  const linkedSapLines = await prisma.sapInvoiceLine.count({ where: { OR: [{ matchedOrderId: { in: orderIds } }, { matchedOrderLineId: { in: lineIds } }] } });
  console.log(
    `\nWill delete: ${orders.length} orders, ${lineIds.length} lines, ${dispatchIds.length} dispatches, ${deliveryIds.length} deliveries, ` +
      `${demandIds.length} shortage records, ${claimIds.length} invoice claims, ${approvalRequestIds.length} approval requests, ` +
      `${documentIds.length} PO documents (+ picking, handovers, history).` +
      `\nWill keep but unlink: ${linkedSapLines} SAP invoice line(s) matched to these orders.`
  );

  if (!confirm) {
    console.log("\nDRY RUN -- nothing was changed. Re-run with --confirm to delete permanently.");
    return;
  }

  const admin = await prisma.user.findFirst({ where: { role: "ADMINISTRATOR" }, select: { id: true } });

  await prisma.$transaction(
    async (tx) => {
      const inOrders = { in: orderIds };
      const inLines = { in: lineIds };
      const inClaims = { in: claimIds };

      // 1. Unlink records that are not test data.
      await tx.sapInvoiceLine.updateMany({ where: { matchedOrderId: inOrders }, data: { matchedOrderId: null } });
      await tx.sapInvoiceLine.updateMany({ where: { matchedOrderLineId: inLines }, data: { matchedOrderLineId: null } });
      await tx.sapInvoice.updateMany({ where: { matchedOrderId: inOrders }, data: { matchedOrderId: null } });
      await tx.quotation.updateMany({ where: { convertedOrderId: inOrders }, data: { convertedOrderId: null } });
      await tx.messageIntake.updateMany({ where: { linkedOrderId: inOrders }, data: { linkedOrderId: null } });
      await tx.messageIntake.updateMany({ where: { resultingOrderDocumentId: { in: documentIds } }, data: { resultingOrderDocumentId: null } });
      await tx.creditNote.updateMany({ where: { claimId: inClaims }, data: { claimId: null } });
      await tx.extractedOrderLine.updateMany({ where: { resultingOrderLineId: inLines }, data: { resultingOrderLineId: null } });
      await tx.outboundMessage.updateMany({ where: { relatedOrderId: inOrders }, data: { relatedOrderId: null } });
      await tx.outboundMessage.updateMany({ where: { relatedDispatchRecordId: { in: dispatchIds } }, data: { relatedDispatchRecordId: null } });
      await tx.outboundMessage.updateMany({ where: { relatedDeliveryRecordId: { in: deliveryIds } }, data: { relatedDeliveryRecordId: null } });

      // 2. Invoice claims raised against these orders.
      await tx.claimReturnLostSale.deleteMany({ where: { claimId: inClaims } });
      await tx.claimReturn.deleteMany({ where: { claimId: inClaims } });
      await tx.invoiceClaimAttachment.deleteMany({ where: { claimId: inClaims } });
      await tx.claimResolution.deleteMany({ where: { claimId: inClaims } });
      await tx.invoiceClaimLine.deleteMany({ where: { claimId: inClaims } });
      await tx.invoiceClaim.deleteMany({ where: { id: inClaims } });

      // 3. Shortages and their outcomes.
      await tx.lostSaleRecord.deleteMany({ where: { unfulfilledDemandId: { in: demandIds } } });
      await tx.customerDecisionEvent.deleteMany({ where: { unfulfilledDemandId: { in: demandIds } } });
      await tx.unfulfilledDemand.updateMany({ where: { supersededByDemandId: { in: demandIds } }, data: { supersededByDemandId: null } });
      await tx.unfulfilledDemand.deleteMany({ where: { id: { in: demandIds } } });

      // 4. Deliveries and dispatches.
      await tx.deliveryLine.deleteMany({ where: { deliveryRecordId: { in: deliveryIds } } });
      await tx.deliveryRecord.deleteMany({ where: { id: { in: deliveryIds } } });
      await tx.dispatchLine.deleteMany({ where: { dispatchRecordId: { in: dispatchIds } } });
      await tx.dispatchRecord.deleteMany({ where: { id: { in: dispatchIds } } });

      // 5. Picking and handovers.
      await tx.orderHandover.deleteMany({ where: { orderId: inOrders } });
      await tx.pickingLine.deleteMany({ where: { orderLineId: inLines } });
      await tx.pickingSession.deleteMany({ where: { orderId: inOrders } });

      // 6. Line-level decisions.
      await tx.priceDecision.deleteMany({ where: { orderLineId: inLines } });
      await tx.productVerification.deleteMany({ where: { orderLineId: inLines } });

      // 7. Approvals, recommendations, SAP order sync.
      await tx.approvalRequest.updateMany({ where: { previousRequestId: { in: approvalRequestIds } }, data: { previousRequestId: null } });
      await tx.approvalEvent.deleteMany({ where: { approvalRequestId: { in: approvalRequestIds } } });
      await tx.approvalRequest.deleteMany({ where: { id: { in: approvalRequestIds } } });
      await tx.decisionRecommendationEvent.deleteMany({ where: { decisionRecommendationId: { in: recommendationIds } } });
      await tx.decisionRecommendation.deleteMany({ where: { id: { in: recommendationIds } } });
      await tx.integrationOperation.deleteMany({ where: { customerOrderId: inOrders } });
      await tx.orderApproval.deleteMany({ where: { orderId: inOrders } });
      await tx.orderStatusHistory.deleteMany({ where: { orderId: inOrders } });

      // 8. PO documents attached to the orders.
      await tx.extractedOrderLine.deleteMany({ where: { extractionRunId: { in: runIds } } });
      await tx.extractionRun.deleteMany({ where: { id: { in: runIds } } });
      await tx.orderDocument.deleteMany({ where: { id: { in: documentIds } } });

      // 9. The orders.
      await tx.orderLine.deleteMany({ where: { id: inLines } });
      const deleted = await tx.customerOrder.deleteMany({ where: { id: inOrders } });
      if (deleted.count !== orders.length) throw new Error(`Expected to delete ${orders.length} orders, deleted ${deleted.count}. Rolled back.`);

      await tx.auditEvent.create({
        data: {
          actorId: admin?.id ?? null,
          action: "TEST_ORDERS_DELETED",
          entityType: "CustomerOrder",
          entityId: "bulk",
          beforeData: { references, lines: lineIds.length, dispatches: dispatchIds.length, claims: claimIds.length, shortages: demandIds.length },
        },
      });
    },
    { timeout: 120_000, maxWait: 20_000 }
  );

  const left = await prisma.customerOrder.count({ where: { reference: { in: references } } });
  console.log(left === 0 ? `\nDeleted ${orders.length} orders and their related records.` : `\nWARNING: ${left} order(s) still present.`);
}

main()
  .catch((error) => {
    console.error("\nFailed -- nothing was deleted (the transaction was rolled back):\n", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
