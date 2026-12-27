import type { PrismaTransactionClient } from "@/lib/prisma";
import { COMPARABLE_STATUSES } from "@/lib/invoice-first/core";
import { sendBlockers, toSendLine, SEND_LINE_SELECT } from "@/lib/invoice-first/send";

/**
 * Milestone 61 -- "start comparing again". Puts every live order back on Orders to Compare and removes
 * everything that came after that point: trips, dispatches, deliveries, uploaded invoices, comparisons,
 * invoice claims and the lost sales recorded against orders.
 *
 * Kept: orders and their lines, customers, products, prices, costs, rates, routes, crew, vehicles, users
 * and the audit log. Run only from scripts/reset-for-recompare.ts (never from the application).
 *
 * Milestone 65: with `to: "RECEIVED"` every live order goes back to the first step instead, its old picking record is
 * removed too, and nothing is marked as sent. The orders are then corrected, sent and compared from the start.
 */

/** Everything that will be removed, as read inside the same transaction: this is also the backup. */
export type ResetTo = "COMPARE" | "RECEIVED";

export async function readRecompare(tx: PrismaTransactionClient, to: ResetTo = "COMPARE") {
  const orders = await tx.customerOrder.findMany({
    where: { OR: [{ status: { in: [...COMPARABLE_STATUSES] } }, { comparedAt: { not: null } }] },
    select: { id: true, reference: true, status: true, customerPoReference: true, sentToInvoicingAt: true, sentToInvoicingById: true, comparedAt: true, comparedById: true, lines: { orderBy: { lineNumber: "asc" }, select: SEND_LINE_SELECT } },
    orderBy: { createdAt: "asc" },
  });
  const orderIds = orders.map((o) => o.id);
  const demandWhere = { OR: [{ orderId: { in: orderIds } }, { invoiceDifferenceId: { not: null } }] };
  const tripRequest = { approvalRequest: { tripId: { not: null } } };
  const linkedCredit = { OR: [{ sapInvoiceId: { not: null } }, { claimId: { not: null } }] };

  const picking = to === "RECEIVED" ? { orderId: { in: orderIds } } : { id: { in: [] as string[] } };
  const rows = {
    approvalEvents: await tx.approvalEvent.findMany({ where: tripRequest }),
    approvalRequests: await tx.approvalRequest.findMany({ where: { tripId: { not: null } } }),
    claimReturnLostSales: await tx.claimReturnLostSale.findMany(),
    claimReturns: await tx.claimReturn.findMany(),
    invoiceClaimAttachments: await tx.invoiceClaimAttachment.findMany(),
    claimResolutions: await tx.claimResolution.findMany(),
    creditNotes: await tx.creditNote.findMany({ where: linkedCredit }),
    invoiceClaimLines: await tx.invoiceClaimLine.findMany(),
    invoiceClaims: await tx.invoiceClaim.findMany(),
    invoiceDeliveryRecords: await tx.invoiceDeliveryRecord.findMany(),
    deliveryLines: await tx.deliveryLine.findMany(),
    deliveryRecords: await tx.deliveryRecord.findMany(),
    dispatchLines: await tx.dispatchLine.findMany(),
    dispatchRecords: await tx.dispatchRecord.findMany(),
    despatchSheetLines: await tx.despatchSheetLine.findMany(),
    tripAttachments: await tx.tripAttachment.findMany(),
    tripSettlementLines: await tx.tripSettlementLine.findMany(),
    tripCashReturns: await tx.tripCashReturn.findMany(),
    tripSettlements: await tx.tripSettlement.findMany(),
    tripCostLines: await tx.tripCostLine.findMany(),
    tripCashAdvances: await tx.tripCashAdvance.findMany(),
    tripStops: await tx.tripStop.findMany(),
    trips: await tx.trip.findMany(),
    customerDecisionEvents: await tx.customerDecisionEvent.findMany({ where: { unfulfilledDemand: demandWhere } }),
    lostSaleRecords: await tx.lostSaleRecord.findMany({ where: { unfulfilledDemand: demandWhere } }),
    unfulfilledDemands: await tx.unfulfilledDemand.findMany({ where: demandWhere }),
    pickingLines: await tx.pickingLine.findMany({ where: { pickingSession: picking } }),
    pickingSessions: await tx.pickingSession.findMany({ where: picking }),
    invoiceDifferences: await tx.orderLineInvoiceDifference.findMany(),
    sapInvoiceLines: await tx.sapInvoiceLine.findMany(),
    sapInvoices: await tx.sapInvoice.findMany(),
    invoiceDocuments: await tx.invoiceDocument.findMany(),
    sapInvoiceImportBatches: await tx.sapInvoiceImportBatch.findMany(),
  };

  // An order never sent to the warehouse is only marked sent when it passes the same checks as the Send button.
  const plan = orders.map((o) => {
    const alreadySent = o.sentToInvoicingAt !== null || o.status === "READY_TO_INVOICE";
    const blockers = alreadySent ? [] : sendBlockers({ status: o.status, customerPoReference: o.customerPoReference, lines: o.lines.map(toSendLine) });
    const comparable = (COMPARABLE_STATUSES as readonly string[]).includes(o.status);
    return { id: o.id, reference: o.reference, status: o.status, sentToInvoicingAt: o.sentToInvoicingAt, sentToInvoicingById: o.sentToInvoicingById, comparedAt: o.comparedAt, comparedById: o.comparedById, comparable, markSent: comparable && blockers.length === 0, blockers };
  });
  return { rows, orders: plan };
}

export type RecompareRead = Awaited<ReturnType<typeof readRecompare>>;

export async function applyRecompare(tx: PrismaTransactionClient, read: RecompareRead, actorId: string, to: ResetTo = "COMPARE"): Promise<void> {
  const { rows, orders } = read;
  const ids = (list: { id: string }[]) => ({ where: { id: { in: list.map((r) => r.id) } } });

  await tx.approvalEvent.deleteMany(ids(rows.approvalEvents));
  await tx.approvalRequest.updateMany({ ...ids(rows.approvalRequests), data: { previousRequestId: null } });
  await tx.approvalRequest.deleteMany(ids(rows.approvalRequests));

  await tx.claimReturnLostSale.deleteMany();
  await tx.claimReturn.deleteMany();
  await tx.invoiceClaimAttachment.deleteMany();
  await tx.claimResolution.deleteMany();
  await tx.creditNote.deleteMany(ids(rows.creditNotes));
  await tx.invoiceClaimLine.deleteMany();
  await tx.invoiceClaim.deleteMany();
  await tx.invoiceDeliveryRecord.deleteMany();

  await tx.deliveryLine.deleteMany();
  await tx.deliveryRecord.deleteMany();
  await tx.dispatchLine.deleteMany();
  await tx.dispatchRecord.deleteMany();

  await tx.despatchSheetLine.deleteMany();
  await tx.tripAttachment.deleteMany();
  await tx.tripSettlementLine.deleteMany();
  await tx.tripCashReturn.deleteMany();
  await tx.tripSettlement.deleteMany();
  await tx.tripCostLine.deleteMany();
  await tx.tripCashAdvance.deleteMany();
  await tx.tripStop.deleteMany();
  await tx.trip.deleteMany();

  await tx.customerDecisionEvent.deleteMany(ids(rows.customerDecisionEvents));
  await tx.lostSaleRecord.deleteMany(ids(rows.lostSaleRecords));
  await tx.unfulfilledDemand.deleteMany(ids(rows.unfulfilledDemands));
  await tx.orderLineInvoiceDifference.deleteMany();
  await tx.pickingSession.deleteMany(ids(rows.pickingSessions)); // its lines go with it

  await tx.sapInvoiceLine.deleteMany();
  await tx.sapInvoice.deleteMany();
  await tx.invoiceDocument.deleteMany();
  await tx.sapInvoiceImportBatch.deleteMany();

  const now = new Date();
  if (to === "RECEIVED") {
    const live = orders.filter((o) => o.comparable);
    await tx.customerOrder.updateMany({ where: { id: { in: live.map((o) => o.id) } }, data: { status: "RECEIVED", sentToInvoicingAt: null, sentToInvoicingById: null, comparedAt: null, comparedById: null } });
    await tx.orderStatusHistory.createMany({ data: live.filter((o) => o.status !== "RECEIVED").map((o) => ({ orderId: o.id, changedById: actorId, fromStatus: o.status, toStatus: "RECEIVED" as const, notes: "Reset to Received: to be corrected, sent and compared again." })) });
  } else for (const o of orders) {
    const moved = o.markSent && o.status !== "READY_TO_INVOICE";
    await tx.customerOrder.update({
      where: { id: o.id },
      data: {
        comparedAt: null,
        comparedById: null,
        ...(o.markSent ? { status: "READY_TO_INVOICE" as const, sentToInvoicingAt: o.sentToInvoicingAt ?? now, sentToInvoicingById: o.sentToInvoicingById ?? actorId } : {}),
      },
    });
    if (moved) await tx.orderStatusHistory.create({ data: { orderId: o.id, changedById: actorId, fromStatus: o.status, toStatus: "READY_TO_INVOICE", notes: "Reset to compare with its SAP invoice again." } });
  }

  await tx.auditEvent.create({
    data: {
      actorId,
      action: to === "RECEIVED" ? "ORDERS_RESET_TO_RECEIVED" : "ORDERS_RESET_FOR_RECOMPARE",
      entityType: "System",
      entityId: "recompare-reset",
      afterData: { removed: countsOf(rows), orders: orders.length },
    },
  });
}

export function countsOf(rows: RecompareRead["rows"]): Record<string, number> {
  return Object.fromEntries(Object.entries(rows).map(([name, list]) => [name, list.length]));
}
