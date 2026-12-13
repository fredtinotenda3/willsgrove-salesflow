import { NextRequest, NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { buildCostTemplateCsv } from "@/lib/costs/coverage";
import { loadSoldCoverage, parseWindow } from "@/lib/costs/coverage-queries";

/**
 * GET /api/costs/coverage-template?days=90 -- Milestone 19C. The cost-import
 * template pre-filled with the item code and selling unit of every recently
 * sold product that has no usable cost. Unit Cost is left empty. SALES_MANAGER
 * or ADMINISTRATOR, like the rest of Routes & costs. Read only.
 */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  if (auth.user.role !== "SALES_MANAGER" && auth.user.role !== "ADMINISTRATOR") return NextResponse.json({ success: false, message: "Not allowed." }, { status: 403 });
  try {
    const days = parseWindow(request.nextUrl.searchParams.get("days") ?? undefined);
    const { coverage, asOf } = await loadSoldCoverage(days, false);
    const csv = buildCostTemplateCsv(coverage.rows, asOf);
    return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="product-cost-template-${asOf}.csv"`, "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("coverage template failed", error);
    return NextResponse.json({ success: false, message: "Could not build the template." }, { status: 500 });
  }
}
