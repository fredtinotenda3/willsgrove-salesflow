import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { loadOrderComparison, type OrderComparison } from "@/lib/invoice-differences/service";
import { scaled, unscaled } from "@/lib/invoice-differences/core";
import { resolveOriginalDemandFields } from "@/lib/lost-sales/resolve-fields";
import { resolveEstimatedLostSaleValue } from "@/lib/lost-sales/estimate-value";
import { BLOCKING_LINE_STATUSES, COMPARABLE_STATUSES, LOST_SALE_REASONS } from "./core";

/**
 * Milestone 57 -- comparing an order with its SAP invoice, the step that replaces recording found quantities.
 *
 * The comparison itself is the M51 engine (lib/invoice-differences): ordered vs invoiced per line, reasons recorded
 * by a person, invoices found by the order's lines (matched by PO) or assigned by a verifier. This module adds:
 *   - the queue: orders sent to invoicing, waiting for their invoice or for the comparison;
 *   - confirming: every difference explained, no unmatched invoice line -> comparedAt is set, the order joins the
 *     dispatch list, and each shortfall whose reason is "not available when invoicing" becomes an UnfulfilledDemand
 *     (source INVOICE_COMPARISON) with its confirmed LostSaleRecord, exactly like a picking shortage did.
 */
type Actor = { id: string; role: string };
type Fail = { ok: false; status: number; message: string };

export type QueueStage = "READY_TO_COMPARE" | "WAITING_FOR_INVOICE" | "NOT_SENT";

export type QueueRow = {
  orderId: string;
  reference: string;
  customerName: string;
  customerPoReference: string | null;
  requestedDeliveryDate: string | null;
  isDemo: boolean;
  currency: string;
  lineCount: number;
  /** Quantity x unit price of the priced lines. */
  orderedValue: string;
  unpricedLines: number;
  invoiceNumbers: string[];
  stage: QueueStage;
  /** Lines or invoice lines a person still has to deal with before confirming (ready-to-compare rows only). */
  needsAttention: number | null;
};

export type ComparisonQueue = { rows: QueueRow[]; total: number; truncated: boolean };

const QUEUE_LIMIT = 300;
const ATTENTION_LIMIT = 60;
const STAGE_ORDER: Record<QueueStage, number> = { READY_TO_COMPARE: 0, WAITING_FOR_INVOICE: 1, NOT_SENT: 2 };

/** M58: one definition of "waiting for comparison", used by the queue and every card that counts it. */
export function uncomparedWhere(includeDemo = false) {
  return { status: { in: [...COMPARABLE_STATUSES] }, comparedAt: null, ...(includeDemo ? {} : { isDemo: false }) };
}

export async function countAwaitingComparison(includeDemo = false): Promise<number> {
  return prisma.customerOrder.count({ where: uncomparedWhere(includeDemo) });
}

export async function listComparisonQueue(includeDemo = false): Promise<ComparisonQueue> {
  const [total, orders] = await Promise.all([
    countAwaitingComparison(includeDemo),
    prisma.customerOrder.findMany({
      where: uncomparedWhere(includeDemo),
      orderBy: [{ requestedDeliveryDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
      take: QUEUE_LIMIT,
      select: {
        id: true,
        reference: true,
        customerPoReference: true,
        requestedDeliveryDate: true,
        sentToInvoicingAt: true,
        status: true,
        currency: true,
        isDemo: true,
        customer: { select: { name: true } },
        assignedSapInvoices: { where: { isCancelledOrReversed: false }, select: { sapDocNum: true } },
        lines: {
          select: {
            requestedQuantity: true,
            customerUnitPrice: true,
            approvedUnitPrice: true,
            matchedSapInvoiceLines: { where: { sapInvoice: { isCancelledOrReversed: false } }, select: { sapInvoice: { select: { sapDocNum: true } } } },
          },
        },
      },
    }),
  ]);
  const rows: QueueRow[] = orders.map((o) => {
    const invoiceNumbers = [...new Set([...o.assignedSapInvoices.map((i) => i.sapDocNum), ...o.lines.flatMap((l) => l.matchedSapInvoiceLines.map((m) => m.sapInvoice.sapDocNum))])].sort();
    let value = new Prisma.Decimal(0);
    let unpricedLines = 0;
    for (const l of o.lines) {
      const price = l.approvedUnitPrice ?? l.customerUnitPrice;
      if (price === null) unpricedLines += 1;
      else value = value.plus(price.times(l.requestedQuantity));
    }
    // "Sent" includes orders that reached invoicing through picking before M57.
    const sent = o.sentToInvoicingAt !== null || o.status === "READY_TO_INVOICE";
    return {
      orderId: o.id,
      reference: o.reference,
      customerName: o.customer.name,
      customerPoReference: o.customerPoReference,
      requestedDeliveryDate: o.requestedDeliveryDate ? o.requestedDeliveryDate.toISOString().slice(0, 10) : null,
      isDemo: o.isDemo,
      currency: o.currency,
      lineCount: o.lines.length,
      orderedValue: value.toFixed(2),
      unpricedLines,
      invoiceNumbers,
      stage: invoiceNumbers.length > 0 ? "READY_TO_COMPARE" : sent ? "WAITING_FOR_INVOICE" : "NOT_SENT",
      needsAttention: null,
    };
  });
  rows.sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage]); // stable: delivery date order is kept within a stage
  const counted = rows.filter((r) => r.stage === "READY_TO_COMPARE").slice(0, ATTENTION_LIMIT);
  for (let i = 0; i < counted.length; i += 8) {
    const batch = counted.slice(i, i + 8);
    const comparisons = await Promise.all(batch.map((r) => loadOrderComparison(r.orderId)));
    batch.forEach((r, k) => {
      const c = comparisons[k];
      r.needsAttention = c ? attentionCount(c) : null;
    });
  }
  return { rows, total, truncated: total > rows.length };
}

/** What blocks confirming, counted: lines with an unexplained/over/outdated/other-unit difference plus unmatched invoice lines. */
export function attentionCount(c: Pick<OrderComparison, "lines" | "extras">): number {
  return c.lines.filter((l) => BLOCKING_LINE_STATUSES.has(l.status)).length + c.extras.length;
}

/** Reasons confirming is not possible yet, in words. Pure over a comparison. */
export function confirmBlockers(c: Pick<OrderComparison, "hasInvoice" | "lines" | "extras">): string[] {
  const out: string[] = [];
  if (!c.hasInvoice) out.push("No SAP invoice is on file for this order yet.");
  const lines = c.lines.filter((l) => BLOCKING_LINE_STATUSES.has(l.status));
  if (lines.length > 0) out.push(`Give a reason for the difference on line${lines.length === 1 ? "" : "s"} ${lines.map((l) => `#${l.lineNumber}`).join(", ")}.`);
  if (c.extras.length > 0) out.push(`${c.extras.length} invoice line${c.extras.length === 1 ? " is" : "s are"} not matched to this order's lines; match or reassign ${c.extras.length === 1 ? "it" : "them"} first.`);
  return out;
}

export type ConfirmResult = { ok: true; lostSaleLines: number } | Fail;

export async function confirmComparison(orderId: string, actor: Actor): Promise<ConfirmResult> {
  if (!(await mayVerifyInvoices(actor))) {
    return { ok: false, status: 403, message: "Only managers, administrators or users allowed to verify invoices can confirm a comparison." };
  }
  return prisma.$transaction(async (tx) => {
    // Same lock the invoice, reason and dispatch paths take: the comparison confirmed is the one in force.
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
    const order = await tx.customerOrder.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, isDemo: true, customerId: true, sentToInvoicingAt: true, comparedAt: true },
    });
    if (!order) return { ok: false as const, status: 404, message: "Order not found." };
    if (!(COMPARABLE_STATUSES as readonly string[]).includes(order.status)) {
      return { ok: false as const, status: 409, message: "A draft, unaccepted, cancelled or rejected order cannot be compared with an invoice." };
    }
    if (order.comparedAt) return { ok: false as const, status: 409, message: "This order was already compared." };

    const comparison = await loadOrderComparison(orderId, tx);
    if (!comparison) return { ok: false as const, status: 404, message: "Order not found." };
    const blockers = confirmBlockers(comparison);
    if (blockers.length > 0) return { ok: false as const, status: 409, message: blockers.join(" ") };

    const now = new Date();
    let lostSaleLines = 0;
    const lostLines = comparison.lines.filter((l) => l.status === "EXPLAINED" && l.latest && LOST_SALE_REASONS.has(l.latest.reason) && scaled(l.invoiceGap) > BigInt(0));
    if (lostLines.length > 0) {
      const [reasonRows, orderLines] = await Promise.all([
        tx.orderLineInvoiceDifference.findMany({
          where: { orderLineId: { in: lostLines.map((l) => l.orderLineId) } },
          orderBy: { createdAt: "desc" },
          select: { id: true, orderLineId: true, reason: true },
        }),
        tx.orderLine.findMany({
          where: { id: { in: lostLines.map((l) => l.orderLineId) } },
          select: { id: true, requestedQuantity: true, originalProductDescription: true, sapItemCodeSnapshot: true, productId: true, product: { select: { sapItemCode: true, itemName: true } } },
        }),
      ]);
      const latestReasonRow = new Map<string, (typeof reasonRows)[number]>();
      for (const r of reasonRows) if (!latestReasonRow.has(r.orderLineId)) latestReasonRow.set(r.orderLineId, r);
      const lineById = new Map(orderLines.map((l) => [l.id, l]));

      for (const l of lostLines) {
        const reasonRow = latestReasonRow.get(l.orderLineId);
        const orderLine = lineById.get(l.orderLineId);
        // Defensive: the comparison above read the same rows under the same lock.
        if (!reasonRow || !orderLine || !LOST_SALE_REASONS.has(reasonRow.reason)) continue;
        const shortText = unscaled(scaled(l.invoiceGap));
        const short = new Prisma.Decimal(shortText);
        const invoiced = new Prisma.Decimal(l.invoiced);
        const resolved = resolveOriginalDemandFields({
          originalProductDescription: orderLine.originalProductDescription,
          sapItemCodeSnapshot: orderLine.sapItemCodeSnapshot,
          productSapItemCode: orderLine.product?.sapItemCode ?? null,
          officialProductDescription: orderLine.product?.itemName ?? null,
        });
        const estimate = await resolveEstimatedLostSaleValue(tx, {
          orderLineId: l.orderLineId,
          customerId: order.customerId,
          productId: orderLine.productId,
          sapItemCodeSnapshot: resolved.sapItemCodeSnapshot,
          quantity: shortText,
          asOf: now,
        });
        // Same shape as a picking shortage: "found" is what was invoiced, the shortfall is confirmed lost at once.
        const demand = await tx.unfulfilledDemand.create({
          data: {
            orderId,
            orderLineId: l.orderLineId,
            customerId: order.customerId,
            source: "INVOICE_COMPARISON",
            invoiceDifferenceId: reasonRow.id,
            productId: orderLine.productId,
            sapItemCodeSnapshot: resolved.sapItemCodeSnapshot,
            productDescriptionSnapshot: resolved.productDescriptionSnapshot,
            requestedQuantity: orderLine.requestedQuantity,
            foundQuantity: invoiced,
            unavailableQuantity: short,
            status: "CONFIRMED_LOST",
            cancelledQuantity: short,
            confirmedLostQuantity: short,
            estimatedUnitPrice: estimate?.unitPrice ?? null,
            estimatedValue: estimate?.value ?? null,
            estimatedValueSource: estimate?.source ?? null,
            isDemo: order.isDemo,
          },
          select: { id: true },
        });
        const reason = invoiced.isZero() ? "PRODUCT_UNAVAILABLE" : "INSUFFICIENT_QUANTITY";
        await tx.lostSaleRecord.create({
          data: {
            unfulfilledDemandId: demand.id,
            quantity: short,
            reason,
            reasonDetail: l.latest?.note ?? null,
            decisionSource: "AUTOMATIC_SYSTEM_RECORDED",
            estimatedUnitPrice: estimate?.unitPrice ?? null,
            estimatedValue: estimate?.value ?? null,
            estimatedValueSource: estimate?.source ?? null,
            remarks: "Found when the order was compared with its SAP invoice.",
            confirmedById: actor.id,
            confirmedAt: now,
          },
        });
        await tx.auditEvent.create({
          data: {
            actorId: actor.id,
            action: "UNFULFILLED_DEMAND_CREATED",
            entityType: "UnfulfilledDemand",
            entityId: demand.id,
            afterData: { orderId, source: "INVOICE_COMPARISON", invoiceDifferenceId: reasonRow.id, unavailableQuantity: shortText, estimatedValue: estimate?.value ?? null },
          },
        });
        lostSaleLines += 1;
      }
    }

    // M58: an order that never went through "Send to invoicing" (received, or left in picking) joins the same flow
    // here: the invoice on file shows it was invoiced. Its status change is recorded like any other.
    const moved = order.status !== "READY_TO_INVOICE";
    await tx.customerOrder.update({
      where: { id: orderId },
      data: {
        comparedAt: now,
        comparedById: actor.id,
        ...(moved ? { status: "READY_TO_INVOICE" as const } : {}),
        ...(order.sentToInvoicingAt ? {} : { sentToInvoicingAt: now, sentToInvoicingById: actor.id }),
      },
    });
    if (moved) {
      await tx.orderStatusHistory.create({
        data: { orderId, changedById: actor.id, fromStatus: order.status, toStatus: "READY_TO_INVOICE", notes: "Compared with its SAP invoice (comparison replaces picking)." },
      });
    }
    await tx.auditEvent.create({
      data: {
        actorId: actor.id,
        action: "ORDER_COMPARED_WITH_INVOICE",
        entityType: "CustomerOrder",
        entityId: orderId,
        afterData: {
          comparedAt: now.toISOString(),
          invoices: comparison.invoices.filter((i) => !i.cancelled).map((i) => i.sapDocNum),
          lines: comparison.lines.map((l) => ({ lineNumber: l.lineNumber, ordered: l.ordered, invoiced: l.invoiced, status: l.status, reason: l.latest?.reason ?? null })),
          lostSaleLines,
        },
      },
    });
    return { ok: true as const, lostSaleLines };
  }, TRANSACTION_OPTIONS);
}
