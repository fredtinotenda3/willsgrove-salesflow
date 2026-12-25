import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { isValidId, readJsonObject } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { saveDraftAsList } from "@/lib/portal/lists";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/portal/lists -- Milestone 55: save a draft's products and quantities as a named list (or replace that list). */
const schema = z.object({ draftId: z.string().max(64), name: z.string().max(100), replace: z.boolean().optional() }).strict();

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success || !isValidId(parsed.data.draftId)) return fail({ status: 400, message: "Invalid request." });
  const r = await saveDraftAsList(auth.principal, parsed.data.draftId, parsed.data.name, parsed.data.replace ?? false);
  return r.ok ? ok({ id: r.id }) : fail(r);
}
