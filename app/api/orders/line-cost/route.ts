import { NextRequest, NextResponse } from "next/server";
import { guardPrices } from "@/lib/pricing/guard";
import { prisma } from "@/lib/prisma";
import { resolveProductCosts } from "@/lib/order-cost-resolution";
import { isSupportedCurrency } from "@/lib/pricing/price-core";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { lookupLineCosts, MAX_LINES_PER_LOOKUP } from "@/lib/costs/line-cost-lookup";
import { isValidId } from "@/lib/http";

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

/**
 * POST: the buying cost for many order lines at once (a 100-line order is one request, not 100).
 * Body: { currency?, customerId?, lines: [{ key, productId?, code?, description? }] }.
 * Each line is resolved by its chosen product, else its SAP code, else its description (see lib/costs/line-cost-lookup.ts).
 * Same permission as GET: people without the prices permission get canSeeCosts: false and nothing else.
 */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const guard = await guardPrices(null, "read");
  if (!guard.ok) return guard.response;
  const headers = { "Cache-Control": "no-store" };
  if (!guard.canEdit) return NextResponse.json({ success: true, canSeeCosts: false }, { headers });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  const b = (body ?? {}) as { currency?: unknown; customerId?: unknown; lines?: unknown };
  const currency = (typeof b.currency === "string" ? b.currency : "USD").trim().toUpperCase();
  if (!isSupportedCurrency(currency)) return NextResponse.json({ success: false, message: "Unsupported currency." }, { status: 400 });
  if (!Array.isArray(b.lines) || b.lines.length === 0 || b.lines.length > MAX_LINES_PER_LOOKUP) {
    return NextResponse.json({ success: false, message: `Send between 1 and ${MAX_LINES_PER_LOOKUP} lines.` }, { status: 400 });
  }
  const customerId = typeof b.customerId === "string" && isValidId(b.customerId) ? b.customerId : null;
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);
  const lines = b.lines.map((raw) => {
    const l = (raw ?? {}) as Record<string, unknown>;
    return { key: text(l.key, 64) ?? "", productId: typeof l.productId === "string" && isValidId(l.productId) ? l.productId : null, code: text(l.code, 50), description: text(l.description, 300) };
  });
  if (lines.some((l) => l.key === "")) return NextResponse.json({ success: false, message: "Every line needs a key." }, { status: 400 });

  try {
    const results = await lookupLineCosts(lines, currency, customerId);
    return NextResponse.json({ success: true, canSeeCosts: true, currency, results }, { headers });
  } catch (error) {
    console.error("Batch line cost lookup failed:", error);
    return NextResponse.json({ success: false, message: "Unable to load the costs." }, { status: 500 });
  }
}
