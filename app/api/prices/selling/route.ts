import type { NextRequest } from "next/server";
import { guardPrices } from "@/lib/pricing/guard";
import { addSellingPrice, listSellingPrices, type SellingFilter } from "@/lib/pricing/price-admin";
import { addSellingSchema } from "@/lib/pricing/validation";
import { json, priceMutation, resultResponse } from "@/lib/pricing/route-helpers";

export async function GET(request: NextRequest) {
  const guard = await guardPrices(null, "read");
  if (!guard.ok) return guard.response;
  const sp = request.nextUrl.searchParams;
  const priceListId = sp.get("listId") ?? "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(priceListId)) return json({ success: false, message: "Choose a price list." }, 400);
  const filter = (["current", "ended", "all"] as const).includes(sp.get("filter") as SellingFilter) ? (sp.get("filter") as SellingFilter) : "current";
  const page = Math.min(10_000, Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1));
  return json({ success: true, ...(await listSellingPrices({ priceListId, q: (sp.get("q") ?? "").slice(0, 80), filter, page })) });
}

export async function POST(request: NextRequest) {
  return priceMutation(request, addSellingSchema, async (input, actorId) => resultResponse(await addSellingPrice(input, actorId)));
}
