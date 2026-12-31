import "server-only";
import { Prisma } from "@prisma/client";
import { addDays, localDate } from "@/lib/director/period";
import { getShortageReport } from "@/lib/lost-sales/shortage-report-queries";
import { orderDayWhere } from "@/lib/metrics/order-day";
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
  const from = localDate(args.from);
  const to = addDays(localDate(args.to), -1);
  const [demands, credits, claimsOpened, shortage] = await Promise.all([
    prisma.unfulfilledDemand.findMany({
      // M91: by order date and only USD orders; a ZWG shortage was added as dollars.
      where: { ...demo, order: { currency: "USD", ...orderDayWhere(from, to) } },
      select: { status: true, confirmedLostQuantity: true, outstandingQuantity: true, estimatedUnitPrice: true, orderLine: { select: { approvedUnitPrice: true, customerUnitPrice: true } } },
    }),
    prisma.creditNote.findMany({ where: { creditNoteDate: { gte: args.from, lt: args.to }, ...demo }, select: { amount: true, currencyCode: true } }),
    prisma.invoiceClaim.count({ where: { createdAt: { gte: args.from, lt: args.to }, ...demo } }),
    getShortageReport({ from, to, currency: "USD", customerId: null, productId: null, period: "month" }),
  ]);
  const split = splitLostSales(demands.map((d) => ({ status: d.status, confirmedLostQuantity: d.confirmedLostQuantity, outstandingQuantity: d.outstandingQuantity, estimatedUnitPrice: d.estimatedUnitPrice, lineApprovedUnitPrice: d.orderLine.approvedUnitPrice, lineCustomerUnitPrice: d.orderLine.customerUnitPrice })));
  // Confirmed lost is the total of the lost sales page for these dates; waiting for a decision stays apart.
  const lost = { ...split, confirmed: { count: shortage.lines.length, value: shortage.totals.lost.toFixed(2), unpriced: shortage.totals.unpriced } };
  // A credit note with no currency recorded is NOT assumed to be USD: it is counted as "other / not recorded".
  const usdCredits = credits.filter((c) => (c.currencyCode ?? "").toUpperCase() === "USD");
  return {
    lost,
    creditNotes: { count: credits.length, usd: usdCredits.reduce((s, c) => s.plus(c.amount), new Prisma.Decimal(0)).toFixed(2), otherCurrencyCount: credits.length - usdCredits.length },
    claimsOpened,
  };
}

export type Leakage = Awaited<ReturnType<typeof loadLeakage>>;
