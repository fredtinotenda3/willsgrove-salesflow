import { NextRequest, NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { globalSearch } from "@/lib/search/global-search";
import { MIN_TERM } from "@/lib/search/terms";

/**
 * GET /api/search?q= -- Milestone 45 global search for any signed-in user (orders, customers, products, trips).
 * Returns identifiers, names and statuses only: never prices, costs or margins. Demo records are excluded.
 */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  try {
    const result = await globalSearch(request.nextUrl.searchParams.get("q"));
    if (!result) return NextResponse.json({ success: false, message: `Type at least ${MIN_TERM} characters.` }, { status: 400, headers: { "Cache-Control": "no-store" } });
    return NextResponse.json({ success: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Global search failed:", error);
    return NextResponse.json({ success: false, message: "Search is unavailable right now." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
