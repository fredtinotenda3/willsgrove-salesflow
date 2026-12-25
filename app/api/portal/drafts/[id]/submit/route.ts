import { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { isValidId } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { submitDraft } from "@/lib/portal/ordering";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/portal/drafts/[id]/submit -- Milestone 54: submit the customer's own draft as an order, once (repeats return the same order). */
type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid draft." });
  const r = await submitDraft(auth.principal, id);
  return r.ok ? ok({ orderId: r.orderId, reference: r.reference }) : fail(r);
}
