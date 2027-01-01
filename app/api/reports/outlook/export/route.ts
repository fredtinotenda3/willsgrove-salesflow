import { NextRequest, NextResponse } from "next/server";
import { getBusinessOutlook } from "@/lib/outlook/queries";
import { outlookSheets } from "@/lib/outlook/sheets";
import { requireManagementReportAccess } from "@/lib/reporting/access";
import { recordReportExport } from "@/lib/reporting/export-csv";
import { reportWorkbook } from "@/lib/reporting/workbook";

/** GET /api/reports/outlook/export (M71, Excel since M97) -- Forecast and advice: what to buy, customers, prices to check. Managers only. Audited. */
export async function GET(request: NextRequest) {
  const auth = await requireManagementReportAccess();
  if (!auth.ok) return auth.response;
  const currency = request.nextUrl.searchParams.get("currency") === "ZWG" ? "ZWG" : "USD";
  const now = new Date();
  try {
    const data = await getBusinessOutlook(currency, now);
    const sheets = outlookSheets(data);
    const buffer = await reportWorkbook(sheets, now);
    await recordReportExport({ actorId: auth.user.id, reportId: "forecast-and-advice", filters: { currency, today: data.today, format: "xlsx" }, rowCount: sheets.reduce((s, x) => s + x.rows.length, 0) });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="forecast-and-advice-${data.today}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[forecast and advice] export failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "The export failed. Try again." }, { status: 500 });
  }
}
