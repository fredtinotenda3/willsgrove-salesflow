import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { readJsonObject } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { markNoticesRead } from "@/lib/portal/notifications";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/portal/notifications -- Milestone 55: mark this login's notices read (all, or the ids given). */
const schema = z.object({ ids: z.array(z.string().max(64)).max(200).optional() }).strict();

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  const marked = await markNoticesRead(auth.principal, parsed.data.ids);
  return ok({ marked });
}
