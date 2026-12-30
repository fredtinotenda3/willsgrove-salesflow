import "server-only";
import { REAL_DEMAND } from "@/lib/order-demand";
import { prisma } from "@/lib/prisma";
import { harareWindow } from "./supply-shortfall";

/** Milestone 67 -- orders taken per Harare day and their value before VAT, in one currency. Never added across currencies. */
export type OrderDay = { day: string; orders: number; value: number; /** Lines without a price, so not in the value. */ unpriced: number };

export async function getOrdersByDay(days: number, currency = "USD", now = new Date()): Promise<OrderDay[]> {
  const { dateFrom } = harareWindow(days, now);
  const orders = await prisma.customerOrder.findMany({
    where: { isDemo: false, ...REAL_DEMAND, currency, status: { notIn: ["DRAFT", "AWAITING_ACCEPTANCE", "CANCELLED", "REJECTED"] }, createdAt: { gte: new Date(`${dateFrom}T00:00:00+02:00`) } },
    select: { createdAt: true, lines: { select: { requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true } } },
  });
  return bucketByDay(orders.map((o) => ({ at: o.createdAt, lines: o.lines.map((l) => ({ quantity: Number(l.requestedQuantity), price: (l.approvedUnitPrice ?? l.customerUnitPrice) === null ? null : Number(l.approvedUnitPrice ?? l.customerUnitPrice) })) })), dateFrom, days);
}

/** Every day of the window is present, so a day without orders shows as empty rather than disappearing. */
export function bucketByDay(orders: { at: Date; lines: { quantity: number; price: number | null }[] }[], dateFrom: string, days: number): OrderDay[] {
  const out = new Map<string, OrderDay>();
  const start = new Date(`${dateFrom}T00:00:00Z`).getTime();
  for (let i = 0; i < days; i++) {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    out.set(day, { day, orders: 0, value: 0, unpriced: 0 });
  }
  for (const o of orders) {
    const d = out.get(new Date(o.at.getTime() + 2 * 3_600_000).toISOString().slice(0, 10));
    if (!d) continue;
    d.orders++;
    for (const l of o.lines) {
      if (l.price === null) d.unpriced++;
      else d.value += l.quantity * l.price;
    }
  }
  return [...out.values()];
}
