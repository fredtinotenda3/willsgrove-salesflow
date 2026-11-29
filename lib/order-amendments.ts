/**
 * Adding items to an order AFTER it was created (customer phones in "add 2
 * boxes of tomatoes" to a PO already on the system).
 *
 * Rules:
 *  - Allowed only while the order has not reached the warehouse (status
 *    RECEIVED / PENDING_VERIFICATION / READY_FOR_APPROVAL / APPROVED).
 *    Once picking has started the picked quantities, assembly form,
 *    invoice handover and dispatch are all built from the existing lines,
 *    so silently growing the order would make them disagree; the caller is
 *    told to put the extra items on a follow-up order instead.
 *  - Lines are APPENDED (never edits or deletes of existing lines), priced
 *    the same way order creation prices them (customer's price list, never
 *    mixing currencies), and recorded in the audit log and the order's
 *    status timeline, so the original order stays reconstructable.
 */
import "server-only";
import { Prisma, OrderStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import type { OrderLineInput } from "@/lib/order-validation";

export const AMENDABLE_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  OrderStatus.RECEIVED,
  OrderStatus.PENDING_VERIFICATION,
  OrderStatus.READY_FOR_APPROVAL,
  OrderStatus.APPROVED,
]);

export type AddLinesResult =
  | { ok: true; addedLineNumbers: number[] }
  | { ok: false; status: number; message: string; code?: "NOT_AMENDABLE" };

export async function addOrderLines(
  orderId: string,
  lines: OrderLineInput[],
  reason: string | null,
  actorId: string
): Promise<AddLinesResult> {
  if (lines.length === 0) return { ok: false, status: 400, message: "Add at least one line." };

  const productIds = [...new Set(lines.map((l) => l.productId).filter((id): id is string => Boolean(id)))];
  if (productIds.length > 0) {
    const found = await prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true } });
    if (found.length !== productIds.length) return { ok: false, status: 400, message: "One or more referenced products do not exist." };
  }

  return prisma.$transaction(async (tx) => {
    // Row lock so two people adding items at once cannot get the same line numbers
    // and a concurrent "start picking" cannot slip in between the check and the insert.
    await tx.$queryRaw`SELECT id FROM "CustomerOrder" WHERE id = ${orderId} FOR UPDATE`;
    const order = await tx.customerOrder.findUnique({
      where: { id: orderId },
      select: { id: true, reference: true, status: true, customerId: true, currency: true, isDemo: true, lines: { select: { lineNumber: true }, orderBy: { lineNumber: "desc" }, take: 1 } },
    });
    if (!order) return { ok: false as const, status: 404, message: "Order not found." };
    if (!AMENDABLE_ORDER_STATUSES.has(order.status)) {
      return {
        ok: false as const,
        status: 409,
        code: "NOT_AMENDABLE" as const,
        message: "Picking has already started on this order, so its lines are fixed. Put the extra items on a follow-up order for the same customer.",
      };
    }

    const needPrice = lines.filter((l) => l.customerUnitPrice == null && l.productId).map((l) => l.productId as string);
    const resolved = needPrice.length > 0 ? await resolveCustomerPriceListPrices(tx, order.customerId, needPrice, new Date()) : null;
    const canApply = resolved?.currencyCode != null && resolved.currencyCode === order.currency;
    const listPrice = (productId: string | null | undefined) => (canApply && productId ? (resolved?.priceByProductId.get(productId) ?? null) : null);

    const start = (order.lines[0]?.lineNumber ?? 0) + 1;
    const numbers: number[] = [];
    for (const [i, line] of lines.entries()) {
      const price = line.customerUnitPrice ?? listPrice(line.productId);
      await tx.orderLine.create({
        data: {
          orderId: order.id,
          lineNumber: start + i,
          originalProductDescription: line.originalProductDescription,
          productId: line.productId ?? null,
          sapItemCodeSnapshot: line.sapItemCodeSnapshot ?? null,
          requestedQuantity: new Prisma.Decimal(line.requestedQuantity),
          requestedUnitCode: line.requestedUnitCode,
          customerUnitPrice: price != null ? new Prisma.Decimal(price) : null,
          salesNotes: line.salesNotes ?? null,
          isDemo: order.isDemo,
        },
      });
      numbers.push(start + i);
    }

    const range = numbers.length === 1 ? `line ${numbers[0]}` : `lines ${numbers[0]}-${numbers[numbers.length - 1]}`;
    const note = `${lines.length} item${lines.length === 1 ? "" : "s"} added after the order was received (${range})${reason ? `: ${reason}` : "."}`;
    await tx.orderStatusHistory.create({
      data: { orderId: order.id, changedById: actorId, fromStatus: order.status, toStatus: order.status, notes: note.slice(0, 1000) },
    });
    await tx.auditEvent.create({
      data: {
        actorId,
        action: "ORDER_LINES_ADDED",
        entityType: "CustomerOrder",
        entityId: order.id,
        afterData: {
          reference: order.reference,
          reason,
          lines: lines.map((l, i) => ({ lineNumber: numbers[i], description: l.originalProductDescription, productId: l.productId ?? null, quantity: l.requestedQuantity, unit: l.requestedUnitCode })),
        },
      },
    });
    return { ok: true as const, addedLineNumbers: numbers };
  }, TRANSACTION_OPTIONS);
}
