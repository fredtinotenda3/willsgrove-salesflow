import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { isValidId, readJsonObject } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { deleteSavedList, draftFromList, renameSavedList } from "@/lib/portal/lists";
import { fail, ok } from "@/lib/portal/http";

/** POST (order from it / rename) and DELETE /api/portal/lists/[id] -- Milestone 55: one of this login's saved lists. */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.discriminatedUnion("action", [z.object({ action: z.literal("order") }).strict(), z.object({ action: z.literal("rename"), name: z.string().max(100) }).strict()]);

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid list." });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  if (parsed.data.action === "order") {
    const r = await draftFromList(auth.principal, id);
    return r.ok ? ok({ id: r.draftId, copied: r.copied, skipped: r.skipped }) : fail(r);
  }
  const r = await renameSavedList(auth.principal, id, parsed.data.name);
  return r.ok ? ok() : fail(r);
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid list." });
  const r = await deleteSavedList(auth.principal, id);
  return r.ok ? ok() : fail(r);
}
