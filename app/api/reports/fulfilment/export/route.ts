import { NextRequest, NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { recordReportExport } from "@/lib/reporting/export-csv";
import { reportWorkbook } from "@/lib/reporting/workbook";
import { getDeliveryReport, parseDeliveryFilters } from "@/lib/trips/delivery-report";
import { deliverySheets } from "@/lib/trips/delivery-sheets";

/** GET /api/reports/fulfilment/export (M96) -- the tables of the Trips and delivery report. All staff; trip cost only with the prices permission. Audited. */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const now = new Date();
  const f = parseDeliveryFilters((k) => request.nextUrl.searchParams.get(k), now);
  try {
    const actor = await loadPriceActor(auth.user.id);
    const sheets = deliverySheets(await getDeliveryReport(f, now, actor !== null && hasPricePermission(actor)), f);
    const buffer = await reportWorkbook(sheets, now);
    await recordReportExport({ actorId: auth.user.id, reportId: "trips-and-delivery", filters: { ...f, format: "xlsx" }, rowCount: sheets.reduce((s, x) => s + x.rows.length, 0) });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="trips-and-delivery-${f.from}-to-${f.to}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("[trips and delivery] export failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "The export failed. Try again." }, { status: 500 });
  }
}
