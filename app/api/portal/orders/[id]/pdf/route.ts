import { NextRequest } from "next/server";
import { isValidId } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { pdfResponse, standardPoForPortalOrder } from "@/lib/po-pdf/order-pdf";
import { fail } from "@/lib/portal/http";

/** GET /api/portal/orders/[id]/pdf -- M56: the customer's PDF of one of their own orders (their own prices only, unless prices are on). */
type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid order." });
  const built = await standardPoForPortalOrder(auth.principal, id);
  return built ? pdfResponse(built) : fail({ status: 404, message: "Not found." });
}
