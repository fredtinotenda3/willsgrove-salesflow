import { NextRequest, NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { getLossReport, parseLossFilters } from "@/lib/lost-sales/loss-report";
import { lossSheets } from "@/lib/lost-sales/loss-sheets";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { recordReportExport } from "@/lib/reporting/export-csv";
import { reportWorkbook } from "@/lib/reporting/workbook";

/** GET /api/lost-sales/report/export (M95) -- the tables of the Lost sales report. All staff; purchase cost only with the prices permission. Audited. */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const now = new Date();
  const f = parseLossFilters((k) => request.nextUrl.searchParams.get(k), now);
  try {
    const actor = await loadPriceActor(auth.user.id);
    const sheets = lossSheets(await getLossReport(f, now, actor !== null && hasPricePermission(actor)), f);
    const buffer = await reportWorkbook(sheets, now);
    await recordReportExport({ actorId: auth.user.id, reportId: "lost-sales-claims-returns", filters: { ...f, format: "xlsx" }, rowCount: sheets.reduce((s, x) => s + x.rows.length, 0) });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="lost-sales-claims-returns-${f.from}-to-${f.to}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[lost sales] export failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "The export failed. Try again." }, { status: 500 });
  }
}
