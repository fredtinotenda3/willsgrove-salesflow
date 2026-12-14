import "server-only";
import type { PrismaTransactionClient } from "@/lib/prisma";
import { resolveEffectiveCost } from "@/lib/costs/product-cost";
import { costUnitMatches } from "@/lib/costs/line-cost-math";

export type ResolvedLineCost = { unitCost: string; unitOfMeasure: string };

/**
 * The buying cost in force today for each product, in one currency. Returns
 * only products that have one. It never invents a cost and never mixes
 * currencies; the caller applies it to a line only when the units match.
 */
export async function resolveProductCosts(
  tx: Pick<PrismaTransactionClient, "productCost">,
  productIds: readonly string[],
  currency: string,
  asOf: Date
): Promise<Map<string, ResolvedLineCost>> {
  const out = new Map<string, ResolvedLineCost>();
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return out;
  const rows = await tx.productCost.findMany({
    where: { productId: { in: ids }, currency },
    select: { productId: true, currency: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredAt: true },
  });
  const byProduct = new Map<string, typeof rows>();
  for (const r of rows) byProduct.set(r.productId, [...(byProduct.get(r.productId) ?? []), r]);
  for (const [productId, list] of byProduct) {
    const best = resolveEffectiveCost(list, currency, asOf);
    if (best) out.set(productId, { unitCost: best.unitCost.toString(), unitOfMeasure: best.unitOfMeasure });
  }
  return out;
}

export function costForLine(costs: ReadonlyMap<string, ResolvedLineCost>, productId: string | null | undefined, lineUnit: string): string | null {
  if (!productId) return null;
  const c = costs.get(productId);
  return c && costUnitMatches(c.unitOfMeasure, lineUnit) ? c.unitCost : null;
}
