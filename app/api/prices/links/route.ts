import type { NextRequest } from "next/server";
import { linkPrice, unlinkPrice } from "@/lib/pricing/price-links";
import { linkPriceSchema, unlinkPriceSchema } from "@/lib/pricing/validation";
import { priceMutation, resultResponse } from "@/lib/pricing/route-helpers";

/** "Same price as": { priceListId, productId, leaderProductId }. The product's prices on the list become copies of the leader's. */
export async function POST(request: NextRequest) {
  return priceMutation(request, linkPriceSchema, async (input, actorId) => resultResponse(await linkPrice(input, actorId)));
}

/** Remove the link: { priceListId, productId }. The product keeps the price it has now as its own. */
export async function DELETE(request: NextRequest) {
  return priceMutation(request, unlinkPriceSchema, async (input, actorId) => resultResponse(await unlinkPrice(input, actorId)));
}
