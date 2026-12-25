import { NextRequest, NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { prisma } from "@/lib/prisma";
import { toCsv } from "@/lib/admin/csv";
import { isValidDateOnlyString } from "@/lib/dates";
import { getSupplyShortfall, harareWindow } from "@/lib/reporting/supply-shortfall";

/**
 * GET /api/lost-sales/supply-export?from&to&short=1 -- M58. The product table of the Lost sales page as CSV, for the
 * same signed-in users who can open that page. Selling prices only; no cost or margin. Audited.
 */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const params = request.nextUrl.searchParams;
  const window = harareWindow(90);
  const fromParam = params.get("from") ?? "";
  const toParam = params.get("to") ?? "";
  const dateFrom = isValidDateOnlyString(fromParam) ? fromParam : window.dateFrom;
  const dateTo = isValidDateOnlyString(toParam) ? toParam : window.dateTo;
  try {
    const report = await getSupplyShortfall({ dateFrom, dateTo });
    const rows = params.get("short") === "1" ? report.rows.filter((r) => r.shortQty > 0) : report.rows;
    await prisma.auditEvent.create({
      data: { actorId: auth.user.id, action: "DATA_EXPORT", entityType: "SupplyShortfall", entityId: `${dateFrom}..${dateTo}`, afterData: { rows: rows.length, truncated: report.truncated } },
    });
    const csv = toCsv(
      ["SAP item", "Product", "Unit", "Currency", "Lowest unit price", "Highest unit price", "Ordered qty", "Ordered sales", "Supplied qty", "Supplied sales (SAP)", "Short qty", "Lost sales", "Not compared yet qty", "Not invoiced, other qty", "Unpriced qty", "Notes"],
      rows.map((r) => [r.sapItemCode, r.description, r.unit, r.currency, r.priceMin, r.priceMax, r.orderedQty, r.orderedValue, r.suppliedQty, r.suppliedValue, r.shortQty, r.lostValue, r.awaitingQty, r.otherQty, r.unpricedQty, r.notes.join("; ")])
    );
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="ordered-supplied-short-${dateFrom}-to-${dateTo}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Supply shortfall export failed:", error);
    return NextResponse.json({ success: false, message: "The export failed. Try again." }, { status: 500 });
  }
}
