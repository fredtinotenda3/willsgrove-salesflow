/**
 * M58 -- the database side of the ordered / supplied / short report (rules in supply-shortfall-core.ts).
 *
 * Cohort: lines of real (non-demo) orders received in the period that the company accepted -- drafts, unaccepted
 * portal orders, cancelled and rejected orders are not demand we failed to meet. Invoices that are cancelled or
 * reversed supply nothing; superseded shortages are not counted twice. Credit notes are not deducted (labelled).
 */
import "server-only";
import { REAL_DEMAND } from "@/lib/order-demand";
import { inOrderUnits } from "@/lib/invoice-differences/order-units";
import { prisma } from "@/lib/prisma";
import { aggregateShortfall, type ShortfallRow, type ShortfallTotals } from "./supply-shortfall-core";

export type ShortfallReport = { dateFrom: string; dateTo: string; rows: ShortfallRow[]; totals: ShortfallTotals[]; truncated: boolean };

const LINE_LIMIT = 20_000;
const HARARE_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The window of the same length just before the last `days` days. */
export function harareWindowBefore(days: number, now = new Date()) {
  return harareWindow(days, new Date(now.getTime() - days * DAY_MS));
}

/** The last `days` days including today, on the Harare calendar. */
export function harareWindow(days: number, now = new Date()): { dateFrom: string; dateTo: string } {
  const today = new Date(now.getTime() + HARARE_MS);
  return { dateFrom: new Date(today.getTime() - (days - 1) * DAY_MS).toISOString().slice(0, 10), dateTo: today.toISOString().slice(0, 10) };
}

export async function getSupplyShortfall({ dateFrom, dateTo }: { dateFrom: string; dateTo: string }): Promise<ShortfallReport> {
  const from = new Date(`${dateFrom}T00:00:00+02:00`);
  const to = new Date(new Date(`${dateTo}T00:00:00+02:00`).getTime() + DAY_MS);

  const lines = await prisma.orderLine.findMany({
    where: { order: { isDemo: false, ...REAL_DEMAND, status: { notIn: ["DRAFT", "AWAITING_ACCEPTANCE", "CANCELLED", "REJECTED"] }, createdAt: { gte: from, lt: to } } },
    orderBy: { createdAt: "desc" },
    take: LINE_LIMIT,
    select: {
      productId: true,
      sapItemCodeSnapshot: true,
      originalProductDescription: true,
      product: { select: { itemName: true } },
      requestedQuantity: true,
      requestedUnitCode: true,
      approvedUnitPrice: true,
      customerUnitPrice: true,
      unitCost: true,
      orderId: true,
      order: { select: { currency: true, comparedAt: true, customerId: true } },
      matchedSapInvoiceLines: {
        where: { sapInvoice: { isDemo: false, isCancelledOrReversed: false } },
        select: { quantityInvoiced: true, unitOfMeasure: true, sapItemDescription: true, netAmount: true, lineTotal: true, sapInvoice: { select: { currencyCode: true } } },
      },
      unfulfilledDemands: {
        where: { isDemo: false, status: { not: "SUPERSEDED" } },
        select: { confirmedLostQuantity: true, estimatedUnitPrice: true },
      },
    },
  });

  const { rows, totals } = aggregateShortfall(
    lines.map((l) => {
      const price = l.approvedUnitPrice ?? l.customerUnitPrice;
      return {
        compared: l.order.comparedAt !== null,
        orderId: l.orderId,
        customerId: l.order.customerId,
        unitCost: l.unitCost === null ? null : Number(l.unitCost),
        sapItemCode: l.sapItemCodeSnapshot,
        productId: l.productId,
        description: l.product?.itemName ?? l.originalProductDescription,
        unit: l.requestedUnitCode,
        currency: l.order.currency,
        quantity: Number(l.requestedQuantity),
        unitPrice: price === null ? null : Number(price),
        invoiceLines: l.matchedSapInvoiceLines.map((m) => {
          const value = m.netAmount ?? m.lineTotal;
          const own = inOrderUnits({ quantity: m.quantityInvoiced, unit: m.unitOfMeasure, description: m.sapItemDescription }, l.requestedUnitCode);
          return { quantity: Number(own.quantity), unit: own.unit, value: value === null ? null : Number(value), currency: m.sapInvoice.currencyCode };
        }),
        shortages: l.unfulfilledDemands.filter((d) => Number(d.confirmedLostQuantity) > 0).map((d) => ({ quantity: Number(d.confirmedLostQuantity), unitPrice: d.estimatedUnitPrice === null ? null : Number(d.estimatedUnitPrice) })),
      };
    })
  );
  return { dateFrom, dateTo, rows, totals, truncated: lines.length === LINE_LIMIT };
}
