import { NextRequest, NextResponse } from "next/server";
import { requireManagementReportAccess } from "@/lib/reporting/access";
import { recordReportExport } from "@/lib/reporting/export-csv";
import { profitabilitySheets } from "@/lib/profitability/sheets";
import { getProfitabilityReport, resolveProfitPeriod } from "@/lib/profitability/report";
import { reportWorkbook } from "@/lib/reporting/workbook";

/** GET /api/reports/profitability/export?from=YYYY-MM-DD&to=YYYY-MM-DD -- M93: the tables of the page. Managers only; audited. */
export async function GET(request: NextRequest) {
  const auth = await requireManagementReportAccess();
  if (!auth.ok) return auth.response;
  const now = new Date();
  const q = request.nextUrl.searchParams;
  const period = resolveProfitPeriod(q.get("from") ?? undefined, q.get("to") ?? undefined, now);
  try {
    const report = await getProfitabilityReport(period);
    const sheets = profitabilitySheets(report);
    const buffer = await reportWorkbook(sheets, now);
    await recordReportExport({ actorId: auth.user.id, reportId: "profitability", filters: { from: period.from, to: period.to, format: "xlsx" }, rowCount: sheets.reduce((s, x) => s + x.rows.length, 0) });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="profitability-${period.from}-to-${period.to}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[profitability] export failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "Unable to export this report." }, { status: 500 });
  }
}
