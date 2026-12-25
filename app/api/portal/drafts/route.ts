import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { isValidId, readJsonObject } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { createDraft, reorder } from "@/lib/portal/ordering";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/portal/drafts -- Milestone 54: a new, empty draft; with { fromOrderId } a copy of one of this customer's orders ("order again"). */
const schema = z.object({ fromOrderId: z.string().max(64).optional() }).strict();

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  if (parsed.data.fromOrderId) {
    if (!isValidId(parsed.data.fromOrderId)) return fail({ status: 400, message: "Invalid order." });
    const r = await reorder(auth.principal, parsed.data.fromOrderId);
    return r.ok ? ok({ id: r.draftId, copied: r.copied, skipped: r.skipped }) : fail(r);
  }
  const r = await createDraft(auth.principal);
  return r.ok ? ok({ id: r.id }) : fail(r);
}
