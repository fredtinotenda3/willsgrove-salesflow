import { NextRequest, NextResponse } from "next/server";
import { requireManagementReportAccess } from "@/lib/reporting/access";
import { recordReportExport } from "@/lib/reporting/export-csv";
import { directorOverview } from "@/lib/director/overview";
import { overviewWorkbook } from "@/lib/director/overview-xlsx";
import { isDirectorView, resolveDirectorPeriod } from "@/lib/director/period";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";

/**
 * GET /api/reports/director/{mon..sun|week}/export?week=YYYY-MM-DD
 * Milestone 17C -- Excel export of a Director view (M92: the figures of the page itself). SALES_MANAGER/ADMINISTRATOR,
 * enforced here; audited like every report export. Read-only GET (no CSRF).
 */
export async function GET(request: NextRequest, context: { params: Promise<{ view: string }> }) {
  const auth = await requireManagementReportAccess();
  if (!auth.ok) return auth.response;
  const { view } = await context.params;
  if (!isDirectorView(view)) return NextResponse.json({ success: false, message: "Unknown view." }, { status: 404 });
  const now = new Date();
  const { anchor: weekStart } = resolveDirectorPeriod(view, request.nextUrl.searchParams.get("week"), now);
  try {
    const actor = await loadPriceActor(auth.user.id);
    const report = await directorOverview(view, weekStart, now, actor !== null && hasPricePermission(actor));
    const buffer = await overviewWorkbook(report);
    await recordReportExport({ actorId: auth.user.id, reportId: `director-${view}`, filters: { view, weekStart, date: report.period.dateFrom, format: "xlsx" }, rowCount: report.problems.length + report.figures.period.length + report.figures.position.length });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="director-${view}-${report.period.dateFrom}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[director] export failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "Unable to export this view." }, { status: 500 });
  }
}
