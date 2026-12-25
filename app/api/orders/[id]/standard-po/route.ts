import { NextRequest } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { pdfResponse, standardPoForOrder } from "@/lib/po-pdf/order-pdf";

/** GET /api/orders/[id]/standard-po -- M56 (staff): the order as Willsgrove's standard purchase-order PDF. */
type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return Response.json({ success: false, message: "Invalid order." }, { status: 400 });
  const built = await standardPoForOrder(id);
  return built ? pdfResponse(built) : Response.json({ success: false, message: "Order not found." }, { status: 404 });
}
