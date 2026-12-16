import type { NextRequest } from "next/server";
import { setProductUnit } from "@/lib/pricing/price-admin";
import { setProductUnitSchema } from "@/lib/pricing/validation";
import { priceMutation, resultResponse } from "@/lib/pricing/route-helpers";

/** Sets the unit of a product that has none. Price managers only (checked in priceMutation); never changes an existing unit. */
export async function POST(request: NextRequest) {
  return priceMutation(request, setProductUnitSchema, async (input, actorId) => resultResponse(await setProductUnit(input, actorId)));
}
