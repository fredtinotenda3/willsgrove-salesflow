import { NextRequest, NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { prisma } from "@/lib/prisma";
import { toCsv } from "@/lib/admin/csv";
import { parseInsightFilters } from "@/lib/insights/filters";
import { getInsight } from "@/lib/insights/queries";
import { ROW_STATUS_LABELS, STAGE_LABELS } from "@/lib/insights/core";

/** GET /api/insights/export (M59) -- the line table of the Order vs invoice page. Selling figures only. Audited. */
export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const filters = parseInsightFilters((k) => request.nextUrl.searchParams.get(k));
  try {
    const data = await getInsight(filters, { includeCosts: false });
    const rows = data.orders.flatMap((o) =>
      o.rows.map((r) => [o.customerName, o.customerPoReference, o.reference, o.invoiceNumbers.join(" "), o.invoiceDate, STAGE_LABELS[o.stage], o.trip?.reference ?? null, o.currency, r.product, r.unit, r.ordered, r.invoiced, r.variance, r.orderPrice, r.invoicePrice, r.orderValue, r.invoiceValue, ROW_STATUS_LABELS[r.status], r.note])
    );
    await prisma.auditEvent.create({
      data: { actorId: auth.user.id, action: "DATA_EXPORT", entityType: "OrderVsInvoice", entityId: `${filters.from}..${filters.to}`, afterData: { rows: rows.length, stage: filters.stage, truncated: data.truncated } },
    });
    const csv = toCsv(["Customer", "Customer PO", "Order", "Invoices", "Invoice date", "Trip stage", "Trip", "Currency", "Product", "Unit", "Ordered", "Invoiced", "Difference", "Order price", "Invoice price", "Order value", "Invoice value excl VAT", "Status", "Note"], rows);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="order-vs-invoice-${filters.from}-to-${filters.to}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("Order vs invoice export failed:", error);
    return NextResponse.json({ success: false, message: "The export failed. Try again." }, { status: 500 });
  }
}
