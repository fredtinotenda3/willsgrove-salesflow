import type { NextRequest } from "next/server";
import { isValidId } from "@/lib/http";
import { changeSellingPrice, deleteSellingPrice, endSellingPrice } from "@/lib/pricing/price-admin";
import { changeSellingSchema, deleteSellingSchema, endSellingSchema } from "@/lib/pricing/validation";
import { json, priceMutation, resultResponse } from "@/lib/pricing/route-helpers";

type Ctx = { params: Promise<{ id: string }> };

/** Change a price: { mode: "fix" | "change", unitPrice, from? }. */
export async function PATCH(request: NextRequest, context: Ctx) {
  const { id } = await context.params;
  if (!isValidId(id)) return json({ success: false, message: "Invalid price id." }, 400);
  return priceMutation(request, changeSellingSchema, async (input, actorId) => resultResponse(await changeSellingPrice(id, input, actorId)));
}

/** End a price: { lastDay }. */
export async function POST(request: NextRequest, context: Ctx) {
  const { id } = await context.params;
  if (!isValidId(id)) return json({ success: false, message: "Invalid price id." }, 400);
  return priceMutation(request, endSellingSchema, async (input, actorId) => resultResponse(await endSellingPrice(id, input.lastDay, actorId)));
}

/** Remove a price entered by mistake: { reason }. */
export async function DELETE(request: NextRequest, context: Ctx) {
  const { id } = await context.params;
  if (!isValidId(id)) return json({ success: false, message: "Invalid price id." }, 400);
  return priceMutation(request, deleteSellingSchema, async (input, actorId) => resultResponse(await deleteSellingPrice(id, input.reason, actorId)));
}
