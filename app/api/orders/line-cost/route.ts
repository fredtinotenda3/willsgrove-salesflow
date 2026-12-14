import { NextRequest, NextResponse } from "next/server";
import { guardPrices } from "@/lib/pricing/guard";
import { prisma } from "@/lib/prisma";
import { resolveProductCosts } from "@/lib/order-cost-resolution";
import { isSupportedCurrency } from "@/lib/pricing/price-core";

/**
 * The buying cost on file for one product, for the order form. Only people
 * with the prices permission may read it (others get canSeeCosts: false and
 * nothing else), checked against the database on every request.
 * Without a productId it only answers "may I see costs?".
 */
export async function GET(request: NextRequest) {
  const guard = await guardPrices(null, "read");
  if (!guard.ok) return guard.response;
  const headers = { "Cache-Control": "no-store" };
  if (!guard.canEdit) return NextResponse.json({ success: true, canSeeCosts: false }, { headers });

  const productId = request.nextUrl.searchParams.get("productId")?.trim() ?? "";
  if (!productId) return NextResponse.json({ success: true, canSeeCosts: true, cost: null }, { headers });
  const currency = (request.nextUrl.searchParams.get("currency") ?? "USD").trim().toUpperCase();
  if (!isSupportedCurrency(currency)) return NextResponse.json({ success: false, message: "Unsupported currency." }, { status: 400 });

  try {
    const costs = await resolveProductCosts(prisma, [productId], currency, new Date());
    const c = costs.get(productId);
    return NextResponse.json({ success: true, canSeeCosts: true, cost: c ? { unitCost: c.unitCost, unitOfMeasure: c.unitOfMeasure, currency } : null }, { headers });
  } catch (error) {
    console.error("Line cost lookup failed:", error);
    return NextResponse.json({ success: false, message: "Unable to load the cost." }, { status: 500 });
  }
}
