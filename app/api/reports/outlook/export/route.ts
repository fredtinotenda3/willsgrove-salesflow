import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { toCsv } from "@/lib/admin/csv";
import { requireManagementReportAccess } from "@/lib/reporting/access";
import { addDays, mondayOf } from "@/lib/outlook/analysis";
import { getBusinessOutlook } from "@/lib/outlook/queries";
import { CONFIDENCE_LABELS, NEXT_WEEK } from "@/lib/outlook/stats";

/** GET /api/reports/outlook/export (M71) -- expected orders per product, for whoever buys. Managers only. Audited. */
export async function GET(request: NextRequest) {
  const auth = await requireManagementReportAccess();
  if (!auth.ok) return auth.response;
  const currency = request.nextUrl.searchParams.get("currency") === "ZWG" ? "ZWG" : "USD";
  try {
    const data = await getBusinessOutlook(currency);
    const rows = data.products.map((p) => {
      const next = p.forecast.ok ? p.forecast.points[NEXT_WEEK]! : null;
      return [p.name, p.unit, p.lastWeek, next?.expected ?? null, next?.low ?? null, next?.high ?? null, p.missingRate === null ? null : Math.round(p.missingRate * 100), p.expectedMissing, p.missingValue, p.forecast.ok ? CONFIDENCE_LABELS[p.forecast.confidence] : p.forecast.reason];
    });
    await prisma.auditEvent.create({ data: { actorId: auth.user.id, action: "DATA_EXPORT", entityType: "BusinessOutlook", entityId: `${data.today}:${currency}`, afterData: { rows: rows.length } } });
    return new Response(toCsv(["Product", "Unit", "Ordered last week", `Expected in the week of ${addDays(mondayOf(data.today), 7)} (estimate)`, "Low", "High", "Usually missing %", "Expected shortage", `Shortage value ${currency}`, "Confidence"], rows), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="expected-orders-${data.today}.csv"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) {
    console.error("Forecast export failed:", error);
    return NextResponse.json({ success: false, message: "The export failed. Try again." }, { status: 500 });
  }
}
