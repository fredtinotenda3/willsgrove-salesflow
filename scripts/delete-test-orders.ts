/**
 * One-off clean-up: permanently delete specific customer orders (test data)
 * and every record that exists only because of them, so live trading can
 * start from a clean order book.
 *
 *   DRY RUN (default, changes nothing):
 *     npx tsx scripts/delete-test-orders.ts ORD-20261127-F25E2F11 ORD-...
 *   DELETE:
 *     npx tsx scripts/delete-test-orders.ts ORD-20261127-F25E2F11 ORD-... --confirm
 *   DELETE EVERYTHING EXCEPT the orders listed (Milestone 20, go-live clean-up):
 *     npm run db:delete-orders-except -- ORD-KEEP-1 ORD-KEEP-2 ...            (dry run)
 *     npm run db:delete-orders-except -- ORD-KEEP-1 ORD-KEEP-2 ... --expect 111 --confirm
 *   --expect N aborts unless exactly N orders would be deleted.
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
 * Also deleted: invoices RECORDED IN SALESFLOW for these orders (SF-INV-...,
 *   rawSourceData.source = "NATIVE_RECORDING") with their lines, delivery
 *   outcome and any claim raised on them. They are test data created with
 *   the order, and would otherwise keep counting as invoiced revenue.
 *   An order that was already deleted by an earlier run can be passed
 *   again: its leftover SalesFlow-recorded invoices and claims are removed.
 *
 * Kept, only UNLINKED from the deleted order (they are not test-only data):
 *   invoices imported from SAP and their lines, credit notes, quotations,
 *   inbound messages, outbound messages, extracted lines from other documents.
 *
 * Never touched: customers, products, price lists, users, audit log (the
 * audit log is append-only by design; this run adds one entry recording
 * what was deleted). Files already uploaded to storage (R2) for these
 * orders are left in the bucket; the app no longer links to them.
 */
import "dotenv/config";
import { PrismaClient } from "@prisma/client";

const args = process.argv.slice(2);
const confirm = args.includes("--confirm");
const except = args.includes("--except");
const expectIdx = args.indexOf("--expect");
const expected = expectIdx >= 0 ? Number.parseInt(args[expectIdx + 1] ?? "", 10) : null;
if (expectIdx >= 0 && (expected === null || !Number.isInteger(expected) || expected < 0)) {
  console.error("--expect needs a whole number, for example --expect 111.");
  process.exit(1);
}
// Positional references: everything that is not a flag and not the value after --expect.
let references = [...new Set(args.filter((a, i) => !a.startsWith("--") && !(expectIdx >= 0 && i === expectIdx + 1)).map((a) => a.trim().toUpperCase()))];

if (references.length === 0) {
  console.error("Usage: npx tsx scripts/delete-test-orders.ts <ORDER-REF> [<ORDER-REF> ...] [--confirm]\n   or: ... --except <KEEP-REF> [<KEEP-REF> ...] [--expect N] [--confirm]");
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
  if (except) {
    // The listed references are the ones to KEEP; delete every other order.
    const keep = references;
    const found = await prisma.customerOrder.findMany({ where: { reference: { in: keep } }, select: { reference: true } });
    const notFound = keep.filter((r) => !found.some((f) => f.reference === r));
    if (notFound.length > 0) {
      console.error(`Keep-list reference(s) not found, nothing deleted: ${notFound.join(", ")}`);
      process.exit(1);
    }
    const all = await prisma.customerOrder.findMany({ where: { reference: { notIn: keep } }, select: { reference: true } });
    references = all.map((o) => o.reference).sort();
    console.log(`Keeping ${keep.length}: ${keep.join(", ")}`);
    console.log(`Orders to delete: ${references.length}`);
    if (expected !== null && references.length !== expected) {
      console.error(`Expected to delete ${expected} orders but ${references.length} would be deleted. Nothing deleted.`);
      process.exit(1);
    }
    if (references.length === 0) {
      console.log("Nothing to delete.");
      return;
    }
  }
  const orders = await prisma.customerOrder.findMany({
    where: { reference: { in: references } },
    select: { id: true, reference: true, status: true, customer: { select: { name: true } } },
  });
  const NATIVE = { path: ["source"], equals: "NATIVE_RECORDING" } as const;
  // SalesFlow-recorded invoices for these orders: still linked, or (order already deleted) named in the invoice's own note.
  const nativeInvoices = await prisma.sapInvoice.findMany({
    where: {
      AND: [
        { rawSourceData: NATIVE },
        {
          OR: [
            { matchedOrderId: { in: orders.map((o) => o.id) } },
            ...references.map((ref) => ({ rawSourceData: { path: ["note"], string_contains: ref } })),
          ],
        },
      ],
    },
    select: { id: true, sapDocNum: true },
  });
  const missing: string[] = [];
  for (const r of references.filter((ref) => !orders.some((o) => o.reference === ref))) {
    const leftovers = await prisma.sapInvoice.count({ where: { AND: [{ rawSourceData: NATIVE }, { rawSourceData: { path: ["note"], string_contains: r } }] } });
    if (leftovers === 0) missing.push(r);
  }
  if (missing.length > 0) {
    console.error(`Not found, nothing deleted: ${missing.join(", ")}`);
    process.exit(1);
  }
  const alreadyGone = references.filter((r) => !orders.some((o) => o.reference === r));
  if (alreadyGone.length > 0) console.log(`Already deleted (cleaning up leftovers only): ${alreadyGone.join(", ")}`);

  console.log(`Database: ${new URL(url!).host}`);
  for (const o of orders) console.log(`  ${o.reference}  ${o.status.padEnd(18)} ${o.customer?.name ?? ""}`);

  const orderIds = ids(orders);
  const lineIds = ids(await prisma.orderLine.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }));
  const dispatchIds = ids(await prisma.dispatchRecord.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }));
  const deliveryIds = ids(await prisma.deliveryRecord.findMany({ where: { dispatchRecordId: { in: dispatchIds } }, select: { id: true } }));
  const invoiceIds = ids(nativeInvoices);
  const invoiceLineIds = ids(await prisma.sapInvoiceLine.findMany({ where: { sapInvoiceId: { in: invoiceIds } }, select: { id: true } }));
  const invoiceDeliveryIds = ids(await prisma.invoiceDeliveryRecord.findMany({ where: { sapInvoiceId: { in: invoiceIds } }, select: { id: true } }));
  const deliveryLineIds = ids(await prisma.deliveryLine.findMany({ where: { deliveryRecordId: { in: deliveryIds } }, select: { id: true } }));
  const demandIds = ids(await prisma.unfulfilledDemand.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }));
  const claimIds = ids(
    await prisma.invoiceClaim.findMany({
      where: {
        OR: [
          { orderId: { in: orderIds } },
          { deliveryRecordId: { in: deliveryIds } },
          { sapInvoiceId: { in: invoiceIds } },
          { invoiceDeliveryRecordId: { in: invoiceDeliveryIds } },
          {
            lines: {
              some: { OR: [{ orderLineId: { in: lineIds } }, { deliveryLineId: { in: deliveryLineIds } }, { sapInvoiceLineId: { in: invoiceLineIds } }] },
            },
          },
        ],
      },
      select: { id: true },
    })
  );
  // Milestone 17A: trips that carry ONLY these orders are test trips too and
  // go with them (stops, cash advances, settlement, costs, receipts). A trip
  // that also carries a real order is kept; only these dispatches leave it.
  const touchedTrips = await prisma.trip.findMany({
    where: { dispatchRecords: { some: { id: { in: dispatchIds } } } },
    select: { id: true, reference: true, dispatchRecords: { select: { id: true } } },
  });
  const dispatchIdSet = new Set(dispatchIds);
  const tripIds = touchedTrips.filter((t) => t.dispatchRecords.every((d) => dispatchIdSet.has(d.id))).map((t) => t.id);
  const keptTrips = touchedTrips.filter((t) => !tripIds.includes(t.id)).map((t) => t.reference);
  if (keptTrips.length > 0) console.log(`  Trips kept (they also carry other orders): ${keptTrips.join(", ")}`);
  if (tripIds.length > 0) console.log(`  Trips deleted with these orders: ${touchedTrips.filter((t) => tripIds.includes(t.id)).map((t) => t.reference).join(", ")}`);
  const tripSettlementIds = ids(await prisma.tripSettlement.findMany({ where: { tripId: { in: tripIds } }, select: { id: true } }));
  const approvalRequestIds = ids(await prisma.approvalRequest.findMany({ where: { OR: [{ customerOrderId: { in: orderIds } }, { tripId: { in: tripIds } }] }, select: { id: true } }));
  const recommendationIds = ids(await prisma.decisionRecommendation.findMany({ where: { customerOrderId: { in: orderIds } }, select: { id: true } }));
  const documentIds = ids(await prisma.orderDocument.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } }));
  const runIds = ids(await prisma.extractionRun.findMany({ where: { documentId: { in: documentIds } }, select: { id: true } }));

  const linkedSapLines = await prisma.sapInvoiceLine.count({
    where: { sapInvoiceId: { notIn: invoiceIds }, OR: [{ matchedOrderId: { in: orderIds } }, { matchedOrderLineId: { in: lineIds } }] },
  });
  console.log(
    `\nWill delete: ${orders.length} orders, ${lineIds.length} lines, ${dispatchIds.length} dispatches, ${deliveryIds.length} deliveries, ` +
      `${demandIds.length} shortage records, ${claimIds.length} invoice claims, ${approvalRequestIds.length} approval requests, ` +
      `${documentIds.length} PO documents, ${invoiceIds.length} SalesFlow-recorded invoice(s)${nativeInvoices.length ? ` (${nativeInvoices.map((i) => i.sapDocNum).join(", ")})` : ""} (+ picking, handovers, history).` +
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

      // 2. Invoice claims raised against these orders or their SalesFlow-recorded invoices.
      await tx.claimReturnLostSale.deleteMany({ where: { claimId: inClaims } });
      await tx.claimReturn.deleteMany({ where: { claimId: inClaims } });
      await tx.invoiceClaimAttachment.deleteMany({ where: { claimId: inClaims } });
      await tx.claimResolution.deleteMany({ where: { claimId: inClaims } });
      await tx.invoiceClaimLine.deleteMany({ where: { claimId: inClaims } });
      await tx.invoiceClaim.deleteMany({ where: { id: inClaims } });

      // 2b. SalesFlow-recorded invoices (test data). Credit notes are only unlinked.
      await tx.creditNote.updateMany({ where: { sapInvoiceId: { in: invoiceIds } }, data: { sapInvoiceId: null } });
      await tx.invoiceDeliveryRecord.deleteMany({ where: { id: { in: invoiceDeliveryIds } } });
      await tx.sapInvoiceLine.deleteMany({ where: { id: { in: invoiceLineIds } } });
      await tx.sapInvoice.deleteMany({ where: { id: { in: invoiceIds } } });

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

      // 4b. Test trips (Milestone 17A) -- approval requests for them go in step 7.
      await tx.tripAttachment.deleteMany({ where: { tripId: { in: tripIds } } });
      await tx.tripSettlementLine.deleteMany({ where: { settlementId: { in: tripSettlementIds } } });
      await tx.tripCashReturn.deleteMany({ where: { settlementId: { in: tripSettlementIds } } });
      await tx.tripSettlement.deleteMany({ where: { id: { in: tripSettlementIds } } });
      await tx.tripCostLine.deleteMany({ where: { tripId: { in: tripIds } } });
      await tx.tripCashAdvance.deleteMany({ where: { tripId: { in: tripIds } } });
      await tx.tripStop.deleteMany({ where: { tripId: { in: tripIds } } });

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
      await tx.trip.deleteMany({ where: { id: { in: tripIds } } });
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
          beforeData: { references, nativeInvoices: nativeInvoices.map((i) => i.sapDocNum), lines: lineIds.length, dispatches: dispatchIds.length, claims: claimIds.length, shortages: demandIds.length },
        },
      });
    },
    { timeout: 120_000, maxWait: 20_000 }
  );

  const left = await prisma.customerOrder.count({ where: { reference: { in: references } } });
  console.log(
    left === 0
      ? `\nDeleted ${orders.length} order(s), ${invoiceIds.length} SalesFlow-recorded invoice(s) and ${claimIds.length} claim(s), with their related records.`
      : `\nWARNING: ${left} order(s) still present.`
  );
}

main()
  .catch((error) => {
    console.error("\nFailed -- nothing was deleted (the transaction was rolled back):\n", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
