import { NextRequest, NextResponse } from "next/server";
import { requireManagementReportAccess } from "@/lib/reporting/access";
import { recordReportExport } from "@/lib/reporting/export-csv";
import { buildDirectorReport } from "@/lib/director/build";
import { buildDirectorWorkbook } from "@/lib/director/xlsx";
import { isDirectorView, resolveDirectorPeriod } from "@/lib/director/period";

/**
 * GET /api/reports/director/{mon..sun|week}/export?week=YYYY-MM-DD
 * Milestone 17C -- Excel export of a Director view. SALES_MANAGER/ADMINISTRATOR,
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
    const report = await buildDirectorReport(view, weekStart, now, false);
    const buffer = await buildDirectorWorkbook(report);
    await recordReportExport({ actorId: auth.user.id, reportId: `director-${view}`, filters: { view, weekStart, date: report.date, format: "xlsx" }, rowCount: report.sections.length });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="director-${view}-${report.date}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[director] export failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "Unable to export this view." }, { status: 500 });
  }
}
