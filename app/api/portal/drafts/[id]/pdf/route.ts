import { NextRequest } from "next/server";
import { isValidId } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { pdfResponse, standardPoForDraft } from "@/lib/po-pdf/order-pdf";
import { fail } from "@/lib/portal/http";

/** GET /api/portal/drafts/[id]/pdf -- M56: preview the standard PO PDF of one of this login's own unfinished orders. */
type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid draft." });
  const built = await standardPoForDraft(auth.principal, id);
  return built ? pdfResponse(built) : fail({ status: 404, message: "Not found." });
}
