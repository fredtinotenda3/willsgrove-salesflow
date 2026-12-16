import type { NextRequest } from "next/server";
import { guardPrices } from "@/lib/pricing/guard";
import { addBuyingCost, listBuyingCosts, type BuyingFilter } from "@/lib/pricing/price-admin";
import { addBuyingSchema } from "@/lib/pricing/validation";
import { json, priceMutation, resultResponse } from "@/lib/pricing/route-helpers";

export async function GET(request: NextRequest) {
  const guard = await guardPrices(null, "edit");
  if (!guard.ok) return guard.response;
  const sp = request.nextUrl.searchParams;
  const filter: BuyingFilter = sp.get("filter") === "missing" ? "missing" : "all";
  const page = Math.min(10_000, Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1));
  return json({ success: true, ...(await listBuyingCosts({ q: (sp.get("q") ?? "").slice(0, 80), filter, page })) });
}

export async function POST(request: NextRequest) {
  return priceMutation(request, addBuyingSchema, async (input, actorId) => resultResponse(await addBuyingCost({ ...input, setProductUnit: true }, actorId)));
}
