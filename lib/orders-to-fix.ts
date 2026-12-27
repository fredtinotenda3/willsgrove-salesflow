import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { lineProblems, SENDABLE_STATUSES } from "@/lib/invoice-first/core";
import { SEND_LINE_SELECT, toSendLine } from "@/lib/invoice-first/send";

/**
 * Milestone 67 -- orders that cannot move on until a person corrects something, each with a link to the exact place.
 * Worked out from the orders as they are now, so an entry disappears by itself once it is fixed.
 */
export type OrderToFix = { orderId: string; reference: string; customer: string; problem: string; more: number; href: string };

const LINE_WRONG: Prisma.OrderLineWhereInput = {
  OR: [
    { productId: null, sapItemCodeSnapshot: null },
    { requestedUnitCode: "" },
    { requestedQuantity: { lte: 0 } },
    { approvedUnitPrice: null, OR: [{ customerUnitPrice: null }, { customerUnitPrice: { lte: 0 } }] },
    { approvedUnitPrice: { lte: 0 } },
  ],
};
const WHERE: Prisma.CustomerOrderWhereInput = {
  isDemo: false,
  OR: [
    { status: { in: [...SENDABLE_STATUSES] as Prisma.EnumOrderStatusFilter["in"] }, sentToInvoicingAt: null, comparedAt: null, OR: [{ lines: { some: LINE_WRONG } }, { lines: { none: {} } }, { customerPoReference: null }, { customerPoReference: "" }] },
    { status: "AWAITING_ACCEPTANCE", OR: [{ lines: { some: { priceCheck: "TO_CONFIRM" } } }, { lines: { some: LINE_WRONG } }] },
  ],
};

export async function ordersToFix(take = 8): Promise<{ total: number; orders: OrderToFix[] }> {
  const [total, rows] = await Promise.all([
    prisma.customerOrder.count({ where: WHERE }),
    prisma.customerOrder.findMany({
      where: WHERE,
      orderBy: { createdAt: "asc" },
      take,
      select: { id: true, reference: true, status: true, customerPoReference: true, customer: { select: { name: true } }, lines: { orderBy: { lineNumber: "asc" }, select: { ...SEND_LINE_SELECT, priceCheck: true } } },
    }),
  ]);
  return { total, orders: rows.map((o) => ({ orderId: o.id, reference: o.reference, customer: o.customer.name, ...firstProblem(o.id, o.status, o.customerPoReference, o.lines.map((l) => ({ ...toSendLine(l), confirm: l.priceCheck === "TO_CONFIRM" }))) })) };
}

type FixLine = ReturnType<typeof toSendLine> & { confirm: boolean };

/** The first thing to correct on an order and where it is. */
export function firstProblem(orderId: string, status: string, po: string | null, lines: FixLine[]): { problem: string; more: number; href: string } {
  const at = (hash: string) => `/orders/${orderId}#${hash}`;
  const found: { problem: string; href: string }[] = [];
  if (status === "AWAITING_ACCEPTANCE" && lines.some((l) => l.confirm)) found.push({ problem: "Confirm the prices the customer wrote", href: at("customer-prices") });
  if (status !== "AWAITING_ACCEPTANCE" && !po?.trim()) found.push({ problem: "Enter the customer's PO reference", href: at("order-details") });
  if (lines.length === 0) found.push({ problem: "The order has no lines", href: at("order-lines") });
  for (const l of lines) {
    const p = lineProblems(l);
    if (p.length > 0) found.push({ problem: `Line ${l.lineNumber}: ${p.join(", ")}`, href: at(`line-${l.lineNumber}`) });
  }
  const [first] = found;
  return first ? { ...first, more: found.length - 1 } : { problem: "Check this order", more: 0, href: `/orders/${orderId}` };
}
