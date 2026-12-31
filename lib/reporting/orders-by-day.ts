import "server-only";
import { ACCEPTED_ORDER, orderDay, orderDayWhere } from "@/lib/metrics/order-day";
import { prisma } from "@/lib/prisma";
import { harareWindow } from "./supply-shortfall";

/** Milestone 67 -- orders per order date (M91; entry day when an order has none) and their value before VAT, in one currency. Never added across currencies. */
export type OrderDay = { day: string; orders: number; value: number; /** Lines without a price, so not in the value. */ unpriced: number };

export async function getOrdersByDay(days: number, currency = "USD", now = new Date()): Promise<OrderDay[]> {
  const { dateFrom, dateTo } = harareWindow(days, now);
  const orders = await prisma.customerOrder.findMany({
    where: { isDemo: false, ...ACCEPTED_ORDER, currency, ...orderDayWhere(dateFrom, dateTo) },
    select: { orderDate: true, createdAt: true, lines: { select: { requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true } } },
  });
  return bucketByDay(orders.map((o) => ({ day: orderDay(o), lines: o.lines.map((l) => ({ quantity: Number(l.requestedQuantity), price: (l.approvedUnitPrice ?? l.customerUnitPrice) === null ? null : Number(l.approvedUnitPrice ?? l.customerUnitPrice) })) })), dateFrom, days);
}

/** Every day of the window is present, so a day without orders shows as empty rather than disappearing. */
export function bucketByDay(orders: { day: string; lines: { quantity: number; price: number | null }[] }[], dateFrom: string, days: number): OrderDay[] {
  const out = new Map<string, OrderDay>();
  const start = new Date(`${dateFrom}T00:00:00Z`).getTime();
  for (let i = 0; i < days; i++) {
    const day = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
    out.set(day, { day, orders: 0, value: 0, unpriced: 0 });
  }
  for (const o of orders) {
    const d = out.get(o.day);
    if (!d) continue;
    d.orders++;
    for (const l of o.lines) {
      if (l.price === null) d.unpriced++;
      else d.value += l.quantity * l.price;
    }
  }
  return [...out.values()];
}
