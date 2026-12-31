import "server-only";
import { Prisma } from "@prisma/client";
import { businessDate, pickUnitCost } from "@/lib/contribution/line-unit-cost";
import { resolveEffectiveCost } from "@/lib/costs/product-cost";
import { deliveryReturnWhere, legacyReturnLossNotCoveredByDelivery, type ReturnDateRange } from "@/lib/lost-sales/delivery-returns";
import { prisma } from "@/lib/prisma";

/**
 * Milestone 91 -- the only loss on rejected goods: what was thrown away, at purchase cost. Goods resold or back in stock
 * are not a loss, and until someone records which it was, nobody knows, so those lines are counted apart. The unit cost
 * is the one the trip contribution uses (USD, as of departure); a line without a cost is counted, never valued at zero.
 */
export type WriteOffs = {
  /** Delivery lines with a rejected quantity. */
  returnedLines: number;
  /** Of those, the ones where nobody recorded what happened to the goods. */
  notRecordedLines: number;
  thrownAwayLines: number;
  /** Thrown away but not in `value`: no purchase cost, or not a USD order. */
  notValuedLines: number;
  /** USD at purchase cost. Null when the caller may not see costs, or when nothing thrown away could be valued. */
  value: string | null;
};

export type WriteOffFilters = { includeDemo: boolean; customerId?: string | null; dateRange?: ReturnDateRange };

/** `withCost` only for people allowed to see purchase costs; without it the value never leaves this function. */
export async function getWriteOffs(filters: WriteOffFilters, withCost: boolean): Promise<WriteOffs> {
  const [returnedLines, notRecordedLines, lines, damagedOnClaims] = await Promise.all([
    prisma.deliveryLine.count({ where: deliveryReturnWhere(filters) }),
    prisma.deliveryLine.count({ where: { ...deliveryReturnWhere(filters), dispositionRecordedAt: null } }),
    prisma.deliveryLine.findMany({
      where: { ...deliveryReturnWhere(filters), dispositionRecordedAt: { not: null }, writtenOffQuantity: { gt: 0 } },
      select: {
        writtenOffQuantity: true,
        deliveryRecord: { select: { recordedAt: true } },
        dispatchLine: {
          select: {
            dispatchRecord: { select: { departedAt: true } },
            orderLine: { select: { productId: true, requestedUnitCode: true, unitCost: true, unitCostSource: true, createdAt: true, order: { select: { currency: true } } } },
          },
        },
      },
    }),
    // Older returns taken on a claim (not at delivery) as damaged or expired: thrown away, but with no cost recorded.
    prisma.claimReturnLostSale.count({
      where: {
        ...(filters.includeDemo ? {} : { isDemo: false }),
        ...legacyReturnLossNotCoveredByDelivery(),
        ...(filters.customerId ? { customerId: filters.customerId } : {}),
        ...(filters.dateRange && Object.keys(filters.dateRange).length > 0 ? { recordedAt: filters.dateRange } : {}),
      },
    }),
  ]);
  const productIds = [...new Set(lines.flatMap((l) => l.dispatchLine.orderLine.productId ?? []))];
  const costs = withCost && productIds.length > 0 ? await prisma.productCost.findMany({ where: { productId: { in: productIds }, currency: "USD" }, select: { productId: true, currency: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredAt: true } }) : [];
  let value = new Prisma.Decimal(0);
  let valued = 0;
  if (withCost) {
    for (const l of lines) {
      const ol = l.dispatchLine.orderLine;
      if (ol.order.currency !== "USD") continue;
      const date = businessDate(l.dispatchLine.dispatchRecord.departedAt ?? l.deliveryRecord.recordedAt);
      const cost = pickUnitCost({
        row: ol.productId ? resolveEffectiveCost(costs.filter((c) => c.productId === ol.productId), "USD", date) : null,
        lineUnit: ol.requestedUnitCode,
        frozen: ol.unitCost ? { unitCost: ol.unitCost, enteredOn: businessDate(ol.createdAt), source: ol.unitCostSource } : null,
      });
      if (cost.status !== "COSTED") continue;
      value = value.plus(new Prisma.Decimal(cost.unitCost).times(l.writtenOffQuantity!));
      valued++;
    }
  }
  const thrownAwayLines = lines.length + damagedOnClaims;
  return {
    returnedLines,
    notRecordedLines,
    thrownAwayLines,
    notValuedLines: withCost ? thrownAwayLines - valued : 0,
    value: withCost && (valued > 0 || thrownAwayLines === 0) ? value.toFixed(2) : null,
  };
}
