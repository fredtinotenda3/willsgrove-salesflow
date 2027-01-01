import { NextRequest, NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { getInvoicedRevenueReport } from "@/lib/invoiced-revenue/report";
import { getOrderReport, parseReportFilters } from "@/lib/insights/report";
import { orderReportSheets } from "@/lib/insights/sheets";
import { recordReportExport } from "@/lib/reporting/export-csv";
import { reportWorkbook } from "@/lib/reporting/workbook";

/** GET /api/insights/export (M59, Excel since M94) -- the tables of Order against invoice. Every member of staff: selling figures only; managers also get salespeople and SAP's invoices. Audited. */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const now = new Date();
  const f = parseReportFilters((k) => request.nextUrl.searchParams.get(k), now);
  try {
    const manager = auth.user.role === "SALES_MANAGER" || auth.user.role === "ADMINISTRATOR";
    const [report, revenue] = await Promise.all([getOrderReport(f), manager ? getInvoicedRevenueReport({ from: f.from, to: f.to, canSeeCosts: false, withLines: true }) : null]);
    const sheets = orderReportSheets(report, f, revenue);
    const buffer = await reportWorkbook(sheets, now);
    await recordReportExport({ actorId: auth.user.id, reportId: "order-against-invoice", filters: { ...f, format: "xlsx" }, rowCount: sheets.reduce((s, x) => s + x.rows.length, 0) });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="order-against-invoice-${f.from}-to-${f.to}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[order against invoice] export failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "The export failed. Try again." }, { status: 500 });
  }
}
