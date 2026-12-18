/**
 * Milestone 36 -- a unit cost typed on a new order line, when the person ticked "Also save as the Buying cost", becomes
 * the product's new Buying cost (a dated ProductCost row from today, source MANUAL, audited), so the next order and the
 * Prices screen use the corrected figure.
 *
 * Rules:
 *  - only lines with a catalogue product and a valid cost above zero;
 *  - only when the line's unit is the product's own unit (Buying costs are kept per the product's end unit): a per-KG
 *    cost typed on a box product stays on the order only;
 *  - a cost equal to the one already in force is not saved again;
 *  - the caller has already checked the prices permission; this never runs for anyone else.
 * Each line is saved on its own; one that fails is reported and does not stop the others or touch the order.
 */
import { prisma } from "@/lib/prisma";
import { addBuyingCost } from "@/lib/pricing/price-admin";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { resolveProductCosts } from "@/lib/order-cost-resolution";
import { productUnit } from "@/lib/products/end-unit";

export type TypedCostLine = {
  productId?: string | null;
  unitCost?: string | null;
  requestedUnitCode: string;
  saveCostToBook?: boolean;
};

export type CostBookUpdate = { lineNumber: number; saved: boolean; message: string };

const COST_PATTERN = /^\d{1,14}(\.\d{1,4})?$/;

export async function saveTypedCostsToBook(lines: TypedCostLine[], ctx: { orderReference: string; actorId: string; lineNumber?: number }): Promise<CostBookUpdate[]> {
  const wanted = lines
    .map((line, index) => ({ line, lineNumber: index + 1 }))
    .filter(({ line }) => line.saveCostToBook === true && line.productId && line.unitCost != null && String(line.unitCost).trim() !== "");
  if (wanted.length === 0) return [];

  const productIds = [...new Set(wanted.map(({ line }) => line.productId as string))];
  const [products, inForce] = await Promise.all([
    prisma.product.findMany({ where: { id: { in: productIds } }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } }),
    resolveProductCosts(prisma, productIds, "USD", new Date()),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));

  const out: CostBookUpdate[] = [];
  const savedForProduct = new Map<string, string>();
  for (const { line, lineNumber } of wanted) {
    const product = byId.get(line.productId as string);
    const typed = String(line.unitCost).trim();
    if (!product) {
      out.push({ lineNumber, saved: false, message: "the product was not found" });
      continue;
    }
    if (!COST_PATTERN.test(typed) || Number(typed) <= 0) {
      out.push({ lineNumber, saved: false, message: `${product.sapItemCode}: ${typed} is not a valid cost` });
      continue;
    }
    const unit = productUnit({ name: product.itemName, unit: product.unitOfMeasure });
    if (!unit || !costUnitMatches(unit, line.requestedUnitCode)) {
      out.push({ lineNumber, saved: false, message: `${product.sapItemCode} ${product.itemName} is bought per ${unit ?? "an unknown unit"}, the line is per ${line.requestedUnitCode}` });
      continue;
    }
    const earlier = savedForProduct.get(product.id);
    if (earlier !== undefined) {
      out.push({ lineNumber, saved: false, message: Number(earlier) === Number(typed) ? `${product.sapItemCode}: already saved from another line` : `${product.sapItemCode}: another line on this order already saved ${earlier}` });
      continue;
    }
    const current = inForce.get(product.id);
    if (current && costUnitMatches(current.unitOfMeasure, unit) && Number(current.unitCost) === Number(typed)) {
      out.push({ lineNumber, saved: false, message: `${product.sapItemCode}: ${typed} is already the Buying cost` });
      continue;
    }
    try {
      const result = await addBuyingCost({ productId: product.id, unitCost: typed, note: `Corrected on order ${ctx.orderReference}, line ${ctx.lineNumber ?? lineNumber}.` }, ctx.actorId);
      if (result.ok) {
        savedForProduct.set(product.id, typed);
        out.push({ lineNumber: ctx.lineNumber ?? lineNumber, saved: true, message: `${product.sapItemCode} ${product.itemName} now ${typed} per ${unit}` });
      } else {
        out.push({ lineNumber, saved: false, message: `${product.sapItemCode}: ${result.message}` });
      }
    } catch (error) {
      console.error("Saving a typed cost to Buying costs failed:", error);
      out.push({ lineNumber, saved: false, message: `${product.sapItemCode}: could not be saved` });
    }
  }
  return out;
}
