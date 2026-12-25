import "server-only";
import type { PrismaTransactionClient } from "@/lib/prisma";

/**
 * Milestone 57 -- the quantity an order line may be invoiced up to (the "authorised" figure the invoice matcher and
 * the reconciliation pages compare against):
 *   - invoice-first order (sent to invoicing): what was ORDERED -- nothing is picked in SalesFlow any more;
 *   - an order picked before M57: the found quantity of its most recent AUTHORIZED picking, exactly as before.
 * A line with neither (not sent, not picked) has no ceiling and is absent from the map, so it is never a candidate.
 */
export async function invoiceCeilingByLine(db: PrismaTransactionClient, orderLineIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(orderLineIds)];
  if (ids.length === 0) return out;
  const [lines, picked] = await Promise.all([
    db.orderLine.findMany({ where: { id: { in: ids } }, select: { id: true, requestedQuantity: true, order: { select: { sentToInvoicingAt: true } } } }),
    db.pickingLine.findMany({
      where: { orderLineId: { in: ids }, pickingSession: { status: "AUTHORIZED" } },
      orderBy: { pickingSession: { authorizedAt: "desc" } },
      select: { orderLineId: true, foundQuantity: true },
    }),
  ]);
  for (const p of picked) if (!out.has(p.orderLineId) && p.foundQuantity !== null) out.set(p.orderLineId, p.foundQuantity.toString());
  for (const l of lines) if (l.order.sentToInvoicingAt) out.set(l.id, l.requestedQuantity.toString());
  return out;
}
