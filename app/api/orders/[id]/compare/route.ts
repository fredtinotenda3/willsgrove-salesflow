import { NextRequest } from "next/server";
import { isValidId } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { joinOpenTrip } from "@/lib/trips/auto-plan";
import { confirmComparison } from "@/lib/invoice-first/compare";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/orders/[id]/compare (M57) -- confirm that the order was compared with its SAP invoice. Refused while a
 * difference has no reason or an invoice line is unmatched. Managers, administrators and users allowed to verify
 * invoices (checked again in lib/invoice-first/compare.ts, from the database).
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return Response.json({ success: false, message: "Invalid order id." }, { status: 400 });
  try {
    const result = await confirmComparison(id, { id: auth.user.id, role: auth.user.role });
    if (!result.ok) return Response.json({ success: false, message: result.message }, { status: result.status });
    // Milestone 69: straight onto the trip that goes its way, when there is exactly one.
    const trip = await joinOpenTrip(id, auth.user.id);
    return Response.json({ success: true, lostSaleLines: result.lostSaleLines, trip }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Confirming the invoice comparison failed:", error);
    return Response.json({ success: false, message: "Unable to confirm this comparison." }, { status: 500 });
  }
}
