import { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { isValidId } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { confirmDelivery } from "@/lib/portal/receiving";
import { confirmDeliverySchema } from "@/lib/portal/receiving-core";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/portal/orders/[id]/deliveries/[dispatchId]/confirm -- Milestone 68: the customer says what arrived. The trip is not in the answer: it is not the customer's business. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string; dispatchId: string }> }) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const ids = await context.params;
  if (!Object.values(ids).every(isValidId)) return fail({ status: 400, message: "Invalid order." });
  const parsed = confirmDeliverySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail({ status: 400, message: parsed.error.issues[0]?.message ?? "Check the form and try again." });
  try {
    const r = await confirmDelivery(auth.principal, ids.id, ids.dispatchId, parsed.data);
    return r.ok ? ok({ claims: r.claims, targets: r.targets }) : fail(r);
  } catch (error) {
    console.error("Portal confirmDelivery failed:", error);
    return fail({ status: 500, message: "This could not be saved. Try again." });
  }
}
