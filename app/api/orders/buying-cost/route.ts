import type { NextRequest } from "next/server";
import { z } from "zod";
import { priceMutation, json } from "@/lib/pricing/route-helpers";
import { saveTypedCostsToBook } from "@/lib/costs/save-typed-cost";

/**
 * Milestone 36 -- "Update Buying cost to X" on the new-order page. Saves the cost typed on a line as the product's
 * Buying cost from today, straight away (before the order is submitted), with the same rules as on submit: prices
 * permission and CSRF (priceMutation), the product's own unit only, no duplicate of the cost already in force, audited.
 */
const schema = z
  .object({
    productId: z.string().trim().min(1).max(64),
    unitCost: z.string().trim().regex(/^\d{1,14}(\.\d{1,4})?$/, "Cost must be a number with up to 4 decimal places."),
    unit: z.string().trim().min(1).max(20),
    lineNumber: z.number().int().min(1).max(10_000).optional(),
  })
  .strict();

export async function POST(request: NextRequest) {
  return priceMutation(request, schema, async (input, actorId) => {
    const [update] = await saveTypedCostsToBook(
      [{ productId: input.productId, unitCost: input.unitCost, requestedUnitCode: input.unit, saveCostToBook: true }],
      { orderReference: "a new order (before it was submitted)", actorId, lineNumber: input.lineNumber }
    );
    if (!update) return json({ success: false, message: "Nothing to save." }, 400);
    return json({ success: update.saved, message: update.message }, update.saved ? 200 : 409);
  });
}
