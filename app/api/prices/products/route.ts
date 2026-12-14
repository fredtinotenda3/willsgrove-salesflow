import type { NextRequest } from "next/server";
import { guardPrices } from "@/lib/pricing/guard";
import { searchProducts } from "@/lib/pricing/price-admin";
import { json } from "@/lib/pricing/route-helpers";

export async function GET(request: NextRequest) {
  const guard = await guardPrices(null, "read");
  if (!guard.ok) return guard.response;
  const q = (request.nextUrl.searchParams.get("q") ?? "").slice(0, 80);
  return json({ success: true, products: await searchProducts(q) });
}
