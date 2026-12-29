import type { PrismaTransactionClient } from "@/lib/prisma";

/**
 * Milestone 73 -- delete every customer order except a given list, with everything that exists only because of the
 * deleted orders. Run only from scripts/keep-only-orders.ts, never from the application.
 *
 * Deleted with an order: its lines, history, approvals, PO documents, invoicing files, shortages and lost sales,
 * comparison differences, ageing alerts, claims, dispatches, deliveries, submitted portal drafts, and notifications
 * that point at it. A trip goes only when every order on it goes.
 *
 * Kept: customers, products, prices, users, portal logins, the audit log, quotations, messages, and every SAP invoice
 * and credit note. A SAP invoice of a deleted order is a real invoice, so it only loses its link to the order.
 */

export type KeepInput = { keep: readonly string[] };
export const REFERENCE = /^ORD-\d{8}-[0-9A-F]{8}$/;

/** References from a list file: one per line, `#` starts a comment. Throws on anything else, so a typo cannot delete an order. */
export function parseKeepList(text: string): string[] {
  const refs = text.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim().toUpperCase()).filter(Boolean);
  const bad = refs.filter((r) => !REFERENCE.test(r));
  if (bad.length > 0) throw new Error(`Not an order reference: ${bad.join(", ")}`);
  const twice = refs.filter((r, i) => refs.indexOf(r) !== i);
  if (twice.length > 0) throw new Error(`Listed twice: ${[...new Set(twice)].join(", ")}`);
  if (refs.length === 0) throw new Error("The keep list is empty. Nothing is deleted without a list.");
  return refs;
}

const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);

/** Reads, inside the transaction, exactly what would go. `rows` is also the backup. */
export async function readKeepOrders(tx: PrismaTransactionClient, { keep }: KeepInput) {
  const select = { id: true, reference: true, status: true, createdAt: true, customer: { select: { name: true } } } as const;
  const kept = await tx.customerOrder.findMany({ where: { reference: { in: [...keep] } }, select, orderBy: { createdAt: "desc" } });
  const missing = keep.filter((r) => !kept.some((k) => k.reference === r));
  const customerOrder = await tx.customerOrder.findMany({ where: { id: { notIn: ids(kept) } }, include: { customer: { select: { name: true } } }, orderBy: { createdAt: "desc" } });
  const newestKept = kept[0]?.createdAt ?? null;
  const newer = newestKept === null ? [] : customerOrder.filter((o) => o.createdAt > newestKept);

  const orderIds = ids(customerOrder);
  const inOrders = { in: orderIds };
  const orderLine = await tx.orderLine.findMany({ where: { orderId: inOrders } });
  const inLines = { in: ids(orderLine) };
  const dispatchRecord = await tx.dispatchRecord.findMany({ where: { orderId: inOrders } });
  const inDispatches = { in: ids(dispatchRecord) };
  const deliveryRecord = await tx.deliveryRecord.findMany({ where: { dispatchRecordId: inDispatches } });
  const inDeliveries = { in: ids(deliveryRecord) };
  const deliveryLine = await tx.deliveryLine.findMany({ where: { deliveryRecordId: inDeliveries } });

  const touched = await tx.trip.findMany({ where: { dispatchRecords: { some: { id: inDispatches } } }, include: { dispatchRecords: { select: { id: true, orderId: true } } } });
  const goes = new Set(orderIds);
  const trip = touched.filter((t) => t.dispatchRecords.every((d) => goes.has(d.orderId)));
  const tripsKept = touched.filter((t) => !trip.includes(t)).map((t) => t.reference);
  const inTrips = { in: ids(trip) };
  const tripSettlement = await tx.tripSettlement.findMany({ where: { tripId: inTrips } });
  const inSettlements = { in: ids(tripSettlement) };

  // Invoices SalesFlow itself recorded for these orders (before SAP invoices were uploaded) are part of the order.
  const ofOrders = [{ assignedOrderId: inOrders }, { matchedOrderId: inOrders }, { lines: { some: { OR: [{ matchedOrderId: inOrders }, { matchedOrderLineId: inLines }] } } }];
  const linked = await tx.sapInvoice.findMany({ where: { OR: ofOrders }, include: { lines: { select: { id: true, matchedOrderId: true, matchedOrderLineId: true, matchStatus: true } } } });
  const own = linked.filter((i) => i.source === "SALESFLOW_RECORD" && i.lines.every((l) => l.matchedOrderId === null || goes.has(l.matchedOrderId)) && (i.assignedOrderId === null || goes.has(i.assignedOrderId)));
  const sapInvoice = own;
  const inOwn = { in: ids(own) };
  const sapInvoiceLine = await tx.sapInvoiceLine.findMany({ where: { sapInvoiceId: inOwn } });
  const invoiceDeliveryRecord = await tx.invoiceDeliveryRecord.findMany({ where: { sapInvoiceId: inOwn } });
  const unlink = linked.filter((i) => !own.includes(i));

  const invoiceClaim = await tx.invoiceClaim.findMany({
    where: { OR: [{ orderId: inOrders }, { deliveryRecordId: inDeliveries }, { sapInvoiceId: inOwn }, { lines: { some: { OR: [{ orderLineId: inLines }, { deliveryLineId: { in: ids(deliveryLine) } }, { sapInvoiceLineId: { in: ids(sapInvoiceLine) } }] } } }] },
  });
  const inClaims = { in: ids(invoiceClaim) };
  const unfulfilledDemand = await tx.unfulfilledDemand.findMany({ where: { OR: [{ orderId: inOrders }, { orderLineId: inLines }] } });
  const inDemands = { in: ids(unfulfilledDemand) };
  const approvalRequest = await tx.approvalRequest.findMany({ where: { OR: [{ customerOrderId: inOrders }, { tripId: inTrips }] } });
  const inRequests = { in: ids(approvalRequest) };
  const decisionRecommendation = await tx.decisionRecommendation.findMany({ where: { customerOrderId: inOrders } });
  const orderDocument = await tx.orderDocument.findMany({ where: { orderId: inOrders } });
  const extractionRun = await tx.extractionRun.findMany({ where: { documentId: { in: ids(orderDocument) } } });
  const portalDraft = await tx.portalDraft.findMany({ where: { submittedOrderId: inOrders }, include: { lines: true, uploadLines: true } });
  const pages = new Set([...orderIds.map((i) => `/orders/${i}`), ...ids(trip).map((i) => `/trips/${i}`)]);
  const notification = (await tx.notification.findMany({ where: { OR: [{ link: { startsWith: "/orders/" } }, { link: { startsWith: "/trips/" } }] } })).filter((n) => pages.has((n.link ?? "").split(/[?#]/)[0]!.split("/").slice(0, 3).join("/")));

  /** In the order they can be deleted: what points at a record goes before the record. */
  const rows = {
    claimReturnLostSale: await tx.claimReturnLostSale.findMany({ where: { claimId: inClaims } }),
    claimReturn: await tx.claimReturn.findMany({ where: { claimId: inClaims } }),
    invoiceClaimAttachment: await tx.invoiceClaimAttachment.findMany({ where: { claimId: inClaims } }),
    claimResolution: await tx.claimResolution.findMany({ where: { claimId: inClaims } }),
    invoiceClaimLine: await tx.invoiceClaimLine.findMany({ where: { claimId: inClaims } }),
    invoiceClaim,
    invoiceDeliveryRecord,
    sapInvoiceLine,
    sapInvoice,
    lostSaleRecord: await tx.lostSaleRecord.findMany({ where: { unfulfilledDemandId: inDemands } }),
    customerDecisionEvent: await tx.customerDecisionEvent.findMany({ where: { unfulfilledDemandId: inDemands } }),
    unfulfilledDemand,
    orderLineInvoiceDifference: await tx.orderLineInvoiceDifference.findMany({ where: { OR: [{ orderId: inOrders }, { orderLineId: inLines }] } }),
    invoiceAgeingAlert: await tx.invoiceAgeingAlert.findMany({ where: { orderId: inOrders } }),
    deliveryLine,
    deliveryRecord,
    dispatchLine: await tx.dispatchLine.findMany({ where: { OR: [{ dispatchRecordId: inDispatches }, { orderLineId: inLines }] } }),
    dispatchRecord,
    tripAttachment: await tx.tripAttachment.findMany({ where: { tripId: inTrips } }),
    tripSettlementLine: await tx.tripSettlementLine.findMany({ where: { settlementId: inSettlements } }),
    tripCashReturn: await tx.tripCashReturn.findMany({ where: { settlementId: inSettlements } }),
    tripSettlement,
    tripCostLine: await tx.tripCostLine.findMany({ where: { tripId: inTrips } }),
    tripCashAdvance: await tx.tripCashAdvance.findMany({ where: { tripId: inTrips } }),
    tripStop: await tx.tripStop.findMany({ where: { tripId: inTrips } }),
    despatchSheetLine: await tx.despatchSheetLine.findMany({ where: { tripId: inTrips } }),
    approvalEvent: await tx.approvalEvent.findMany({ where: { approvalRequestId: inRequests } }),
    approvalRequest,
    trip,
    orderHandover: await tx.orderHandover.findMany({ where: { orderId: inOrders } }),
    pickingLine: await tx.pickingLine.findMany({ where: { orderLineId: inLines } }),
    pickingSession: await tx.pickingSession.findMany({ where: { orderId: inOrders } }),
    priceDecision: await tx.priceDecision.findMany({ where: { orderLineId: inLines } }),
    productVerification: await tx.productVerification.findMany({ where: { orderLineId: inLines } }),
    decisionRecommendationEvent: await tx.decisionRecommendationEvent.findMany({ where: { decisionRecommendationId: { in: ids(decisionRecommendation) } } }),
    decisionRecommendation,
    integrationOperation: await tx.integrationOperation.findMany({ where: { customerOrderId: inOrders } }),
    orderApproval: await tx.orderApproval.findMany({ where: { orderId: inOrders } }),
    orderStatusHistory: await tx.orderStatusHistory.findMany({ where: { orderId: inOrders } }),
    portalNotification: await tx.portalNotification.findMany({ where: { orderId: inOrders } }),
    portalDraft,
    extractedOrderLine: await tx.extractedOrderLine.findMany({ where: { extractionRunId: { in: ids(extractionRun) } } }),
    extractionRun,
    orderDocument,
    orderLine,
    notification,
    customerOrder,
  };
  return { kept, missing, newer, tripsKept, unlink, rows };
}

export type KeepOrdersRead = Awaited<ReturnType<typeof readKeepOrders>>;
export const countsOf = (rows: KeepOrdersRead["rows"]) => Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length])) as Record<keyof KeepOrdersRead["rows"], number>;

type Deleter = { deleteMany: (args: { where: { id: { in: string[] } } }) => Promise<{ count: number }> };

export async function applyKeepOrders(tx: PrismaTransactionClient, read: KeepOrdersRead, actorId: string): Promise<void> {
  if (read.missing.length > 0 || read.kept.length === 0) throw new Error("The keep list does not match the orders. Nothing deleted.");
  const { rows } = read;
  const inOrders = { in: ids(rows.customerOrder) };
  const inLines = { in: ids(rows.orderLine) };
  const inDocuments = { in: ids(rows.orderDocument) };

  // Records that stay only lose their link to what goes.
  await tx.sapInvoiceLine.updateMany({ where: { sapInvoiceId: { in: ids(read.unlink) }, OR: [{ matchedOrderId: inOrders }, { matchedOrderLineId: inLines }] }, data: { matchedOrderId: null, matchedOrderLineId: null, matchStatus: "UNMATCHED" } });
  await tx.sapInvoice.updateMany({ where: { assignedOrderId: inOrders }, data: { assignedOrderId: null } });
  await tx.sapInvoice.updateMany({ where: { matchedOrderId: inOrders }, data: { matchedOrderId: null } });
  for (const invoice of read.unlink.filter((i) => !i.isCancelledOrReversed)) {
    const statuses = (await tx.sapInvoiceLine.findMany({ where: { sapInvoiceId: invoice.id }, select: { matchStatus: true } })).map((l) => l.matchStatus);
    if (statuses.includes("UNMATCHED")) await tx.sapInvoice.update({ where: { id: invoice.id }, data: { reconciliationStatus: statuses.every((s) => s === "UNMATCHED") ? "UNMATCHED" : "PARTIALLY_MATCHED" } });
  }
  await tx.quotation.updateMany({ where: { convertedOrderId: inOrders }, data: { convertedOrderId: null } });
  await tx.messageIntake.updateMany({ where: { linkedOrderId: inOrders }, data: { linkedOrderId: null } });
  await tx.messageIntake.updateMany({ where: { resultingOrderDocumentId: inDocuments }, data: { resultingOrderDocumentId: null } });
  await tx.portalDraft.updateMany({ where: { sourceDocumentId: inDocuments, submittedOrderId: null }, data: { sourceDocumentId: null } });
  await tx.extractedOrderLine.updateMany({ where: { resultingOrderLineId: inLines }, data: { resultingOrderLineId: null } });
  await tx.creditNote.updateMany({ where: { claimId: { in: ids(rows.invoiceClaim) } }, data: { claimId: null } });
  await tx.creditNote.updateMany({ where: { sapInvoiceId: { in: ids(rows.sapInvoice) } }, data: { sapInvoiceId: null } });
  await tx.unfulfilledDemand.updateMany({ where: { supersededByDemandId: { in: ids(rows.unfulfilledDemand) } }, data: { supersededByDemandId: null } });
  await tx.approvalRequest.updateMany({ where: { previousRequestId: { in: ids(rows.approvalRequest) } }, data: { previousRequestId: null } });

  for (const [model, list] of Object.entries(rows)) {
    if (list.length === 0) continue;
    const { count } = await (tx[model as keyof typeof rows] as unknown as Deleter).deleteMany({ where: { id: { in: ids(list) } } });
    if (count !== list.length) throw new Error(`${model}: expected to delete ${list.length}, deleted ${count}. Nothing changed.`);
  }
  const left = await tx.customerOrder.count();
  if (left !== read.kept.length) throw new Error(`${left} orders would be left instead of ${read.kept.length}. Nothing changed.`);
  await tx.auditEvent.create({ data: { actorId, action: "ORDERS_DELETED_EXCEPT", entityType: "CustomerOrder", entityId: "bulk", beforeData: { deleted: rows.customerOrder.map((o) => o.reference), counts: countsOf(rows) }, afterData: { kept: read.kept.map((o) => o.reference) } } });
}
