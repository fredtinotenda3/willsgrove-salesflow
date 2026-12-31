import "server-only";
import { WAITING_STEPS, ageOrders, type AgedOrder, type WaitingOrder } from "@/lib/director/overview-core";
import { ORDER_STEP_WHERE } from "@/lib/order-stage-where";
import { prisma } from "@/lib/prisma";

/**
 * Milestone 92 -- every order that is waiting now, with the moment its present step began. The steps are the ones of the
 * Orders page (ORDER_STEP_WHERE), so the counts are the same. Nothing here belongs to a period: it is the position now.
 */
export const WAITING_LIMIT = 3000;

export async function waitingOrders(now: Date): Promise<{ orders: AgedOrder[]; truncated: boolean }> {
  const steps = await Promise.all(
    WAITING_STEPS.map(async ({ key }) => {
      const rows = await prisma.customerOrder.findMany({
        where: { AND: [{ isDemo: false }, ORDER_STEP_WHERE[key]] },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: WAITING_LIMIT + 1,
        select: {
          id: true, reference: true, currency: true, createdAt: true, acceptedAt: true, sentToInvoicingAt: true, comparedAt: true,
          customer: { select: { name: true } },
          lines: { select: { requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true } },
          dispatchRecords: { where: { status: "DEPARTED" }, orderBy: { departedAt: "asc" }, take: 1, select: { departedAt: true } },
        },
      });
      return rows.map((o): WaitingOrder => {
        const prices = o.lines.map((l) => ({ quantity: Number(l.requestedQuantity), price: l.approvedUnitPrice ?? l.customerUnitPrice }));
        const since = { RECEIVED: o.acceptedAt, TO_COMPARE: o.sentToInvoicingAt, READY_TO_DISPATCH: o.comparedAt, DISPATCHED: o.dispatchRecords[0]?.departedAt }[key] ?? o.createdAt;
        return {
          id: o.id, reference: o.reference, customer: o.customer.name, step: key, since,
          value: o.currency === "USD" && prices.length > 0 && prices.every((p) => p.price !== null) ? Math.round(prices.reduce((sum, p) => sum + p.quantity * Number(p.price), 0) * 100) / 100 : null,
        };
      });
    }),
  );
  return { orders: ageOrders(steps.flatMap((s) => s.slice(0, WAITING_LIMIT)), now), truncated: steps.some((s) => s.length > WAITING_LIMIT) };
}
