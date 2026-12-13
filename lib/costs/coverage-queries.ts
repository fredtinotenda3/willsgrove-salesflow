import "server-only";
import { prisma } from "@/lib/prisma";
import { classifyCoverage, type Coverage, type SoldProduct } from "@/lib/costs/coverage";
import { COVERAGE_CURRENCY } from "@/lib/costs/coverage";

/**
 * Milestone 19C -- which products we actually sold lately have a usable cost.
 * "Sold" = on a dispatch line of a dispatch that has departed in the window.
 * The unit is the unit the order line was sold in.
 */

export const COVERAGE_WINDOWS = [30, 90, 180] as const;
export type CoverageWindow = (typeof COVERAGE_WINDOWS)[number];

export function parseWindow(value: string | undefined): CoverageWindow {
  const n = Number(value);
  return (COVERAGE_WINDOWS as readonly number[]).includes(n) ? (n as CoverageWindow) : 90;
}

export async function loadSoldCoverage(days: CoverageWindow, includeDemo: boolean): Promise<{ coverage: Coverage; asOf: string; since: string }> {
  const now = new Date();
  const since = new Date(now.getTime() - days * 86_400_000);
  const lines = await prisma.dispatchLine.findMany({
    where: { dispatchRecord: { departedAt: { gte: since, lte: now }, status: { not: "CANCELLED" }, ...(includeDemo ? {} : { isDemo: false }) }, orderLine: { productId: { not: null } } },
    select: { orderLine: { select: { productId: true, requestedUnitCode: true, originalProductDescription: true, product: { select: { sapItemCode: true, itemName: true } } } } },
  });
  const sold = new Map<string, SoldProduct>();
  for (const l of lines) {
    const pid = l.orderLine.productId;
    if (!pid) continue;
    const key = `${pid}|${l.orderLine.requestedUnitCode.trim().toUpperCase()}`;
    const existing = sold.get(key);
    if (existing) existing.lines += 1;
    else sold.set(key, { productId: pid, itemCode: l.orderLine.product?.sapItemCode ?? null, name: l.orderLine.product?.itemName ?? l.orderLine.originalProductDescription, unit: l.orderLine.requestedUnitCode, lines: 1 });
  }
  const productIds = [...new Set([...sold.values()].map((s) => s.productId))];
  const costs = productIds.length ? await prisma.productCost.findMany({ where: { productId: { in: productIds }, currency: COVERAGE_CURRENCY }, select: { productId: true, currency: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredAt: true } }) : [];
  const asOf = now.toISOString().slice(0, 10);
  return { coverage: classifyCoverage([...sold.values()], costs, asOf), asOf, since: since.toISOString().slice(0, 10) };
}
