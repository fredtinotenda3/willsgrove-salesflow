import "server-only";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { COMPARABLE_STATUSES } from "./core";

/**
 * Milestone 59 -- undo a confirmed comparison so the order can be compared again.
 *
 * What it undoes: the confirmation itself (comparedAt) and the lost sales that confirming created. What it keeps: the
 * order, its invoices and their line matches, and every recorded reason. The removed lost-sale figures are written in
 * full to the audit event, so nothing disappears without a record.
 *
 * Refused while the order has a dispatch or delivery (cancel the dispatch first): a delivery must never be left
 * pointing at an unconfirmed comparison.
 */
type Actor = { id: string; role: string };

export type ComparedOrder = {
  orderId: string;
  reference: string;
  customerName: string;
  customerPoReference: string | null;
  comparedAt: string;
  lostSaleLines: number;
  /** Why it cannot be reset, or null. */
  blockedBy: string | null;
};

const blockedBy = (dispatches: number) => (dispatches > 0 ? "it has a dispatch or delivery; cancel the dispatch first" : null);

export async function listComparedOrders(): Promise<ComparedOrder[]> {
  const orders = await prisma.customerOrder.findMany({
    where: { comparedAt: { not: null }, status: { in: [...COMPARABLE_STATUSES] }, isDemo: false },
    orderBy: { comparedAt: "desc" },
    take: 200,
    select: {
      id: true,
      reference: true,
      customerPoReference: true,
      comparedAt: true,
      customer: { select: { name: true } },
      _count: { select: { dispatchRecords: { where: { status: { not: "CANCELLED" } } }, unfulfilledDemands: { where: { source: "INVOICE_COMPARISON" } } } },
    },
  });
  return orders.map((o) => ({
    orderId: o.id,
    reference: o.reference,
    customerName: o.customer.name,
    customerPoReference: o.customerPoReference,
    comparedAt: o.comparedAt!.toISOString(),
    lostSaleLines: o._count.unfulfilledDemands,
    blockedBy: blockedBy(o._count.dispatchRecords),
  }));
}

export type ReopenResult = { ok: true; reopened: string[]; refused: { reference: string; reason: string }[]; lostSalesRemoved: number } | { ok: false; status: number; message: string };

/** Each order is its own transaction: one refusal never stops the others. */
export async function reopenComparisons(orderIds: readonly string[], reasonRaw: string, actor: Actor): Promise<ReopenResult> {
  if (!(await mayVerifyInvoices(actor))) return { ok: false, status: 403, message: "Only managers, administrators or users allowed to verify invoices can reset a comparison." };
  const reason = reasonRaw.trim();
  if (reason.length < 10) return { ok: false, status: 400, message: "Say why the comparison is being reset (at least 10 characters)." };

  const reopened: string[] = [];
  const refused: { reference: string; reason: string }[] = [];
  let lostSalesRemoved = 0;
  for (const orderId of new Set(orderIds)) {
    const result = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
      const order = await tx.customerOrder.findUnique({
        where: { id: orderId },
        select: { reference: true, status: true, comparedAt: true, comparedById: true, _count: { select: { dispatchRecords: { where: { status: { not: "CANCELLED" } } } } } },
      });
      if (!order) return { reference: orderId, refused: "order not found" };
      const no = (why: string) => ({ reference: order.reference, refused: why });
      if (!order.comparedAt) return no("it is not compared");
      if (!(COMPARABLE_STATUSES as readonly string[]).includes(order.status)) return no("the order is past the comparison stage");
      const blocked = blockedBy(order._count.dispatchRecords);
      if (blocked) return no(blocked);

      const demands = await tx.unfulfilledDemand.findMany({
        where: { orderId, source: "INVOICE_COMPARISON" },
        include: { lostSaleRecords: true, _count: { select: { decisionEvents: true } } },
      });
      if (demands.some((d) => d._count.decisionEvents > 0)) return no("a customer decision is recorded against one of its lost sales");
      const ids = demands.map((d) => d.id);
      await tx.lostSaleRecord.deleteMany({ where: { unfulfilledDemandId: { in: ids } } });
      await tx.unfulfilledDemand.deleteMany({ where: { id: { in: ids } } });
      await tx.customerOrder.update({ where: { id: orderId }, data: { comparedAt: null, comparedById: null } });
      await tx.auditEvent.create({
        data: {
          actorId: actor.id,
          action: "ORDER_COMPARISON_REOPENED",
          entityType: "CustomerOrder",
          entityId: orderId,
          beforeData: {
            comparedAt: order.comparedAt.toISOString(),
            comparedById: order.comparedById,
            lostSales: demands.map((d) => ({
              orderLineId: d.orderLineId,
              product: d.productDescriptionSnapshot,
              quantity: d.unavailableQuantity.toString(),
              estimatedValue: d.estimatedValue?.toString() ?? null,
              invoiceDifferenceId: d.invoiceDifferenceId,
              records: d.lostSaleRecords.length,
            })),
          },
          afterData: { reason },
        },
      });
      return { reference: order.reference, removed: demands.length };
    }, TRANSACTION_OPTIONS);
    if ("refused" in result) refused.push({ reference: result.reference, reason: result.refused! });
    else {
      reopened.push(result.reference);
      lostSalesRemoved += result.removed;
    }
  }
  return { ok: true, reopened, refused, lostSalesRemoved };
}
