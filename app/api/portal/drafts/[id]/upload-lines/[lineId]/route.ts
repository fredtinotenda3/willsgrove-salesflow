import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { isValidId, readJsonObject } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { resolveUploadLine } from "@/lib/portal/upload";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/portal/drafts/[id]/upload-lines/[lineId] -- Milestone 55: choose the product for a line from the file, or leave it out. */
type RouteContext = { params: Promise<{ id: string; lineId: string }> };
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("drop") }).strict(),
  z.object({ action: z.literal("choose"), productId: z.string().max(64), quantity: z.union([z.string().max(20), z.number()]), unit: z.string().max(20).optional() }).strict(),
]);

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id, lineId } = await context.params;
  if (!isValidId(id) || !isValidId(lineId)) return fail({ status: 400, message: "Invalid line." });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  const a = parsed.data;
  if (a.action === "choose" && !isValidId(a.productId)) return fail({ status: 400, message: "Choose a product." });
  const r = await resolveUploadLine(auth.principal, id, lineId, a.action === "drop" ? { drop: true } : { productId: a.productId, quantity: a.quantity, unit: a.unit });
  return r.ok ? ok() : fail(r);
}
