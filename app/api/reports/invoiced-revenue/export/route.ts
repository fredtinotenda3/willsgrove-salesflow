import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireManagementReportAccess } from "@/lib/reporting/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { hasPricePermission } from "@/lib/pricing/access";
import { resolveProfitPeriod } from "@/lib/profitability/report";
import { getInvoicedRevenueReport } from "@/lib/invoiced-revenue/report";
import { invoicedLinesCsv } from "@/lib/invoiced-revenue/export";

/**
 * GET /api/reports/invoiced-revenue/export?from&to -- Milestone 53. Managers and administrators. Every SAP invoice
 * line in the period whose net value is known, with the price check; buying cost and gross profit columns only for
 * users with the prices permission (checked here, on the server). Audited like the other exports.
 */
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const auth = await requireManagementReportAccess();
  if (!auth.ok) return auth.response;
  const params = request.nextUrl.searchParams;
  const period = resolveProfitPeriod(params.get("from") ?? undefined, params.get("to") ?? undefined, new Date());
  const actor = await loadPriceActor(auth.user.id);
  const canSeeCosts = actor !== null && hasPricePermission(actor);
  try {
    const report = await getInvoicedRevenueReport({ from: period.from, to: period.to, canSeeCosts, withLines: true });
    const lines = report.lines ?? [];
    await prisma.auditEvent.create({
      data: { actorId: auth.user.id, action: "DATA_EXPORT", entityType: "InvoicedRevenue", entityId: `${period.from}..${period.to}`, afterData: { rows: lines.length, withCosts: canSeeCosts, truncated: report.truncated } },
    });
    return new Response(invoicedLinesCsv(lines, canSeeCosts), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="invoiced-lines-${period.from}-to-${period.to}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Invoiced revenue export failed:", error);
    return NextResponse.json({ success: false, message: "The export failed. Try again." }, { status: 500 });
  }
}
