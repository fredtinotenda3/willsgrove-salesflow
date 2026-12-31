import { NextResponse, type NextRequest } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { getShortageReport, parseShortageFilters } from "@/lib/lost-sales/shortage-report-queries";
import { buildCsv, csvResponseHeaders, recordReportExport } from "@/lib/reporting/export-csv";

/** Milestone 90 -- every short order line behind the lost sales page, with the same filters. Same access as the page. */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const filters = parseShortageFilters((key) => request.nextUrl.searchParams.get(key));
  try {
    const { lines, truncated } = await getShortageReport(filters);
    const csv = buildCsv(
      lines.map((l) => ({ day: l.day, reference: l.reference, customer: l.customer, sapItemCode: l.sapItemCode ?? "", product: l.product, unit: l.unit, ordered: String(l.ordered), short: String(l.short), lost: l.lost === null ? "" : l.lost.toFixed(2), currency: filters.currency })),
      [
        { key: "day", header: "Order date" }, { key: "reference", header: "Order" }, { key: "customer", header: "Customer" }, { key: "sapItemCode", header: "SAP item code" }, { key: "product", header: "Product" },
        { key: "unit", header: "Unit" }, { key: "ordered", header: "Asked for" }, { key: "short", header: "Not supplied" }, { key: "lost", header: "Lost value" }, { key: "currency", header: "Currency" },
      ],
    );
    await recordReportExport({ actorId: auth.user.id, reportId: "lost-sales-shortages", filters: { ...filters, truncated }, rowCount: lines.length });
    return new NextResponse(csv, { headers: csvResponseHeaders("lost-sales") });
  } catch (error) {
    console.error("Lost sales export failed:", error);
    return NextResponse.json({ success: false, message: "Unable to export lost sales." }, { status: 500 });
  }
}
