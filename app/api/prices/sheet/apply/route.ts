import type { NextRequest } from "next/server";
import { applySheet } from "@/lib/pricing/price-admin";
import { applySheetSchema } from "@/lib/pricing/validation";
import { priceMutation, resultResponse } from "@/lib/pricing/route-helpers";

/** Step 2: save the rows the person confirmed. Each row is its own transaction; the result lists every outcome. */
export async function POST(request: NextRequest) {
  return priceMutation(request, applySheetSchema, async (input, actorId) => resultResponse(await applySheet(input, actorId)), 400_000);
}
