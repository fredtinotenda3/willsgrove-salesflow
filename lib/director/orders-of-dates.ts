import "server-only";
import { ACCEPTED_ORDER, orderDay, orderDayWhere } from "@/lib/metrics/order-day";
import { prisma } from "@/lib/prisma";

/** Milestone 92 -- the orders behind a bar of "What became of the orders": the same orders and the same sums, one per row. USD. */
export type DatedOrder = { id: string; reference: string; customer: string; day: string; ordered: number; invoiced: number; lost: number; compared: boolean; unpriced: number };
const cents = (n: number) => Math.round(n * 100) / 100;
export const DATED_LIMIT = 500;

export async function ordersOfDates(from: string, to: string): Promise<{ orders: DatedOrder[]; truncated: boolean }> {
  const rows = await prisma.customerOrder.findMany({
    where: { isDemo: false, currency: "USD", ...ACCEPTED_ORDER, ...orderDayWhere(from, to), lines: { some: {} } },
    orderBy: [{ orderDate: "asc" }, { createdAt: "asc" }],
    take: DATED_LIMIT + 1,
    select: {
      id: true, reference: true, orderDate: true, createdAt: true, comparedAt: true, customer: { select: { name: true } },
      lines: {
        select: {
          requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true,
          matchedSapInvoiceLines: { where: { sapInvoice: { isDemo: false, isCancelledOrReversed: false, OR: [{ currencyCode: "USD" }, { currencyCode: null }] } }, select: { netAmount: true, lineTotal: true } },
          unfulfilledDemands: { where: { isDemo: false, status: { not: "SUPERSEDED" } }, select: { confirmedLostQuantity: true, estimatedUnitPrice: true } },
        },
      },
    },
  });
  const orders = rows.slice(0, DATED_LIMIT).map((o) => {
    let ordered = 0, invoiced = 0, lost = 0, unpriced = 0;
    for (const l of o.lines) {
      const price = l.approvedUnitPrice ?? l.customerUnitPrice;
      if (price === null) unpriced++;
      else ordered += Number(l.requestedQuantity) * Number(price);
      for (const m of l.matchedSapInvoiceLines) invoiced += Number(m.netAmount ?? m.lineTotal ?? 0);
      if (o.comparedAt) for (const d of l.unfulfilledDemands) lost += Number(d.confirmedLostQuantity) * Number(d.estimatedUnitPrice ?? price ?? 0);
    }
    return { id: o.id, reference: o.reference, customer: o.customer.name, day: orderDay(o), ordered: cents(ordered), invoiced: cents(invoiced), lost: cents(lost), compared: o.comparedAt !== null, unpriced };
  });
  return { orders, truncated: rows.length > DATED_LIMIT };
}
