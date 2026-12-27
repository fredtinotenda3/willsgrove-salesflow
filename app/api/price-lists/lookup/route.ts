import { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import { prisma } from "@/lib/prisma";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { resolveCustomerPriceListUnitPrice } from "@/lib/price-list-queries";
import { isValidId } from "@/lib/http";

/**
 * Real Business Data Onboarding round, follow-up fix: backs the
 * quotation-line product picker's price-prefill (see
 * app/quotations/new/new-quotation-form.tsx's selectProduct). Same
 * no-role-gate convention as app/api/price-lists/route.ts and quotation
 * creation itself (any authenticated user) -- this is a read-only
 * lookup, not a mutation.
 *
 * Returns { success: true, price: null } (never a 404/error) when the
 * customer has no price list assigned or no matching entry exists --
 * "no price found" is an expected, routine outcome here, not a failure;
 * the caller leaves the price field blank for the operator, same as
 * before this endpoint existed.
 */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const customerId = request.nextUrl.searchParams.get("customerId");
  const productId = request.nextUrl.searchParams.get("productId");

  if (!customerId || !isValidId(customerId) || !productId || !isValidId(productId)) {
    return Response.json({ success: false, message: "customerId and productId are required." }, { status: 400 });
  }

  try {
    const price = await resolveCustomerPriceListUnitPrice(customerId, productId);
    return Response.json({ success: true, price }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Price-list price lookup failed:", error);
    return Response.json({ success: false, message: "Unable to look up a price." }, { status: 500 });
  }
}

const MAX_PRODUCTS = 300;

/**
 * M64: selling prices for many order lines in one request. Body: { customerId: string | null, productIds: string[] }.
 * Without a customer it answers with the shared list's price, which the form asks again once the customer is chosen.
 * A product with no price is absent from `prices`.
 */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  let body: { customerId?: unknown; productIds?: unknown } | null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const customerId = body?.customerId ?? null;
  const productIds = body?.productIds;
  if ((customerId !== null && (typeof customerId !== "string" || !isValidId(customerId))) || !Array.isArray(productIds) || productIds.length === 0 || productIds.length > MAX_PRODUCTS || !productIds.every((id) => typeof id === "string" && isValidId(id))) {
    return Response.json({ success: false, message: `Send a customerId (or null) and 1 to ${MAX_PRODUCTS} productIds.` }, { status: 400 });
  }
  try {
    const r = await resolveCustomerPriceListPrices(prisma, customerId, productIds as string[]);
    const prices = Object.fromEntries([...r.priceByProductId].map(([id, unitPrice]) => [id, { unitPrice, source: r.sourceByProductId.get(id) ?? "PRICE_LIST" }]));
    return Response.json({ success: true, currencyCode: r.currencyCode, priceListCode: r.priceListCode, prices }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Price lookup failed:", error);
    return Response.json({ success: false, message: "Unable to look up prices." }, { status: 500 });
  }
}
