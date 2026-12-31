import type { Prisma } from "@prisma/client";
import { REAL_DEMAND } from "@/lib/order-demand";
import { addDays, localDate, startOfLocalDay } from "@/lib/director/period";

/**
 * Milestone 91 -- the day an order belongs to in every report: the order date on it, or the Harare day it was entered
 * when it has none. An order typed in on Monday for last Friday is Friday's demand. One rule, so no two pages disagree.
 */
export function orderDay(order: { orderDate: Date | null; createdAt: Date }): string {
  return order.orderDate ? order.orderDate.toISOString().slice(0, 10) : localDate(order.createdAt);
}

/** Orders of the days `from` to `to`, both included (YYYY-MM-DD). Under AND, so it never overwrites another OR. */
export function orderDayWhere(from: string, to: string) {
  return {
    AND: [
      {
        OR: [
          { orderDate: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
          { orderDate: null, createdAt: { gte: startOfLocalDay(from), lt: startOfLocalDay(addDays(to, 1)) } },
        ],
      },
    ],
  } satisfies Prisma.CustomerOrderWhereInput;
}

/** What "orders received" counts everywhere: orders we accepted, not the copies made from invoices (ordered = invoiced there by definition). */
export const ACCEPTED_ORDER = {
  ...REAL_DEMAND,
  status: { notIn: ["DRAFT", "AWAITING_ACCEPTANCE", "CANCELLED", "REJECTED"] },
} satisfies Prisma.CustomerOrderWhereInput;
