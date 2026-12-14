import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";

export type SetLineCostResult = { ok: true; unitCost: string | null } | { ok: false; status: number; message: string };

/**
 * Sets (or clears) the buying cost frozen on one order line. This is a
 * correction to management data, not to what was ordered, so it is allowed at
 * any stage of an order except a cancelled one. The caller must already have
 * checked the prices permission. Every change is audited with the old and new
 * value.
 */
export async function setOrderLineCost(orderId: string, lineId: string, unitCost: string | null, actorId: string): Promise<SetLineCostResult> {
  return prisma.$transaction(async (tx) => {
    const line = await tx.orderLine.findFirst({
      where: { id: lineId, orderId },
      select: { id: true, unitCost: true, unitCostSource: true, order: { select: { status: true, currency: true } } },
    });
    if (!line) return { ok: false as const, status: 404, message: "Line not found on this order." };
    if (line.order.status === "CANCELLED") return { ok: false as const, status: 409, message: "A cancelled order's costs can no longer be changed." };

    const next = unitCost === null ? null : new Prisma.Decimal(unitCost);
    const before = line.unitCost?.toString() ?? null;
    if ((next === null && line.unitCost === null) || (next !== null && line.unitCost !== null && line.unitCost.equals(next))) return { ok: true as const, unitCost: before };

    await tx.orderLine.update({ where: { id: lineId }, data: { unitCost: next, unitCostSource: next === null ? null : "ENTERED" } });
    await tx.auditEvent.create({
      data: {
        actorId,
        action: "ORDER_LINE_COST_UPDATED",
        entityType: "OrderLine",
        entityId: lineId,
        beforeData: { unitCost: before, unitCostSource: line.unitCostSource },
        afterData: { unitCost: next?.toString() ?? null, unitCostSource: next === null ? null : "ENTERED", orderId, currency: line.order.currency },
      },
    });
    return { ok: true as const, unitCost: next?.toString() ?? null };
  }, TRANSACTION_OPTIONS);
}
