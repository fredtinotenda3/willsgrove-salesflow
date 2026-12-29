import "server-only";
import { Prisma } from "@prisma/client";
import type { PrismaTransactionClient } from "@/lib/prisma";
import { inOrderUnits } from "./order-units";

/** Milestone 77 -- what live invoices hold of each order line, in the order line's own unit (an 18 kg box counts 18). */
export async function invoicedInOrderUnits(db: PrismaTransactionClient, where: Prisma.SapInvoiceLineWhereInput): Promise<Map<string, Prisma.Decimal>> {
  const rows = await db.sapInvoiceLine.findMany({
    where: { AND: [where, { matchedOrderLineId: { not: null }, sapInvoice: { isCancelledOrReversed: false } }] },
    select: { matchedOrderLineId: true, quantityInvoiced: true, unitOfMeasure: true, sapItemDescription: true, matchedOrderLine: { select: { requestedUnitCode: true } } },
  });
  const out = new Map<string, Prisma.Decimal>();
  for (const r of rows) {
    const { quantity } = inOrderUnits({ quantity: r.quantityInvoiced, unit: r.unitOfMeasure, description: r.sapItemDescription }, r.matchedOrderLine?.requestedUnitCode ?? null);
    out.set(r.matchedOrderLineId!, (out.get(r.matchedOrderLineId!) ?? new Prisma.Decimal(0)).plus(quantity));
  }
  return out;
}
