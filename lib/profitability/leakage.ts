import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { splitLostSales } from "@/lib/profitability/leakage-core";

/**
 * Milestone 17C/D -- value leaking out of the business in a period, each
 * kind reported on its own (never summed into one "leakage" number):
 * lost sales (confirmed vs awaiting the customer's decision), credit notes
 * dated in the period, claims opened in the period. USD only for money;
 * other currencies are counted and named.
 */

export async function loadLeakage(args: { from: Date; to: Date; includeDemo: boolean }) {
  const demo = args.includeDemo ? {} : { isDemo: false };
  const [demands, credits, claimsOpened] = await Promise.all([
    prisma.unfulfilledDemand.findMany({
      where: { createdAt: { gte: args.from, lt: args.to }, ...demo },
      select: { status: true, confirmedLostQuantity: true, outstandingQuantity: true, estimatedUnitPrice: true, orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true } } },
    }),
    prisma.creditNote.findMany({ where: { creditNoteDate: { gte: args.from, lt: args.to }, ...demo }, select: { amount: true, currencyCode: true } }),
    prisma.invoiceClaim.count({ where: { createdAt: { gte: args.from, lt: args.to }, ...demo } }),
  ]);
  const lost = splitLostSales(demands.map((d) => ({ status: d.status, confirmedLostQuantity: d.confirmedLostQuantity, outstandingQuantity: d.outstandingQuantity, estimatedUnitPrice: d.estimatedUnitPrice, lineApprovedUnitPrice: d.orderLine.approvedUnitPrice, lineCustomerUnitPrice: d.orderLine.customerUnitPrice })));
  // A credit note with no currency recorded is NOT assumed to be USD: it is counted as "other / not recorded".
  const usdCredits = credits.filter((c) => (c.currencyCode ?? "").toUpperCase() === "USD");
  return {
    lost,
    creditNotes: { count: credits.length, usd: usdCredits.reduce((s, c) => s.plus(c.amount), new Prisma.Decimal(0)).toFixed(2), otherCurrencyCount: credits.length - usdCredits.length },
    claimsOpened,
  };
}

export type Leakage = Awaited<ReturnType<typeof loadLeakage>>;
