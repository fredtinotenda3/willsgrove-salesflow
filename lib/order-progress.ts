import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { OrderInvoiceState } from "@/lib/order-display";

/**
 * Invoice progress for a page of orders, read in ONE batched pass (never one
 * query per order) so every list, dashboard and admin page can feed
 * getEffectiveOrderStatus (lib/order-display.ts) the same facts:
 *
 *   invoiceState  NONE    nothing invoiced yet
 *                 PARTIAL some, but not all, of the picked (authorised) quantity is invoiced
 *                 FULL    everything picked has been invoiced
 *   completed     every active invoice has its delivery outcome recorded
 *                 (the "Mark as Done" step) and at least one invoice exists
 *
 * "Active" = not voided (SapInvoice.isCancelledOrReversed = false). Native
 * (recorded in SalesFlow) and SAP-imported invoices count identically, because
 * both are SapInvoice rows matched to the order's lines.
 *
 * Quantities are compared as scaled integers through Prisma.Decimal -- never
 * floats -- so 0.1 + 0.2 style drift cannot flip PARTIAL/FULL.
 */

export type OrderProgress = {
  invoiceState: OrderInvoiceState;
  completed: boolean;
  invoicedQuantity: string;
  authorizedQuantity: string;
  /** A live SAP invoice was verified against the order or has a line matched to it. */
  hasInvoice: boolean;
  /** M57: sent to invoicing (invoice-first flow). */
  sentToInvoicing: boolean;
  /** M57: compared with its SAP invoice. */
  compared: boolean;
};

const NO_PROGRESS: OrderProgress = { invoiceState: "NONE", completed: false, invoicedQuantity: "0", authorizedQuantity: "0", hasInvoice: false, sentToInvoicing: false, compared: false };

export function deriveInvoiceState(invoiced: Prisma.Decimal, authorized: Prisma.Decimal): OrderInvoiceState {
  if (invoiced.lessThanOrEqualTo(0)) return "NONE";
  return invoiced.greaterThanOrEqualTo(authorized) ? "FULL" : "PARTIAL";
}

export async function loadOrderProgress(orderIds: readonly string[]): Promise<Map<string, OrderProgress>> {
  const result = new Map<string, OrderProgress>();
  const ids = [...new Set(orderIds)];
  if (ids.length === 0) return result;

  const [invoices, authorizedRows, flags] = await Promise.all([
    // Milestone 51: line-level, like dispatch. An invoice counts for every order one of its lines is matched to --
    // not only when ALL its lines agree on one order (the header matchedOrderId), so an invoice carrying an extra
    // product, or lines for two orders, still counts for what it did invoice.
    prisma.sapInvoice.findMany({
      where: { isCancelledOrReversed: false, lines: { some: { matchedOrderId: { in: ids } } } },
      select: {
        deliveryRecord: { select: { id: true } },
        lines: { where: { matchedOrderId: { in: ids }, matchedOrderLineId: { not: null } }, select: { matchedOrderId: true, quantityInvoiced: true } },
      },
    }),
    prisma.$queryRaw<{ orderId: string; found: Prisma.Decimal }[]>(Prisma.sql`
      SELECT ps."orderId" AS "orderId", COALESCE(SUM(pl."foundQuantity"), 0) AS found
      FROM "PickingLine" pl
      JOIN "PickingSession" ps ON ps."id" = pl."pickingSessionId"
      WHERE ps."status" = 'AUTHORIZED' AND ps."orderId" IN (${Prisma.join(ids)})
      GROUP BY ps."orderId"
    `),
    prisma.customerOrder.findMany({ where: { id: { in: ids } }, select: { id: true, sentToInvoicingAt: true, comparedAt: true, assignedSapInvoices: { where: { isCancelledOrReversed: false }, take: 1, select: { id: true } } } }),
  ]);
  const flagsById = new Map(flags.map((f) => [f.id, f]));

  const authorizedByOrder = new Map(authorizedRows.map((row) => [row.orderId, new Prisma.Decimal(row.found)]));
  const invoicedByOrder = new Map<string, Prisma.Decimal>();
  const counts = new Map<string, { total: number; done: number }>();

  for (const invoice of invoices) {
    const perOrder = new Map<string, Prisma.Decimal>();
    for (const line of invoice.lines) {
      if (!line.matchedOrderId) continue;
      perOrder.set(line.matchedOrderId, (perOrder.get(line.matchedOrderId) ?? new Prisma.Decimal(0)).plus(line.quantityInvoiced));
    }
    for (const [orderId, quantity] of perOrder) {
      invoicedByOrder.set(orderId, (invoicedByOrder.get(orderId) ?? new Prisma.Decimal(0)).plus(quantity));
      const entry = counts.get(orderId) ?? { total: 0, done: 0 };
      entry.total += 1;
      if (invoice.deliveryRecord) entry.done += 1;
      counts.set(orderId, entry);
    }
  }

  for (const id of ids) {
    const invoiced = invoicedByOrder.get(id) ?? new Prisma.Decimal(0);
    const authorized = authorizedByOrder.get(id) ?? new Prisma.Decimal(0);
    const entry = counts.get(id);
    result.set(id, {
      ...NO_PROGRESS,
      invoiceState: deriveInvoiceState(invoiced, authorized),
      completed: entry !== undefined && entry.total > 0 && entry.done === entry.total,
      invoicedQuantity: invoiced.toString(),
      authorizedQuantity: authorized.toString(),
      hasInvoice: entry !== undefined || (flagsById.get(id)?.assignedSapInvoices.length ?? 0) > 0,
      sentToInvoicing: flagsById.get(id)?.sentToInvoicingAt != null,
      compared: flagsById.get(id)?.comparedAt != null,
    });
  }
  return result;
}

export async function loadSingleOrderProgress(orderId: string): Promise<OrderProgress> {
  return (await loadOrderProgress([orderId])).get(orderId) ?? NO_PROGRESS;
}
