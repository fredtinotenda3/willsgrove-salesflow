import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { issuePortalLink, setPortalAccountEnabled, updatePortalContact } from "@/lib/portal/accounts";
import { fail, ok, siteOrigin } from "@/lib/portal/http";

/** POST /api/portal-accounts/[id] -- Milestone 54 (staff): new link, disable, enable or change contact. Managers and administrators. */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("link") }).strict(),
  z.object({ action: z.literal("disable") }).strict(),
  z.object({ action: z.literal("enable") }).strict(),
  z.object({ action: z.literal("contact"), email: z.string().max(254), name: z.string().max(120) }).strict(),
]);

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requireUserOrResponse(["SALES_MANAGER", "ADMINISTRATOR"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid portal login." });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  const a = parsed.data;
  if (a.action === "link") {
    const r = await issuePortalLink(id, auth.user, siteOrigin(request));
    return r.ok ? ok({ kind: r.kind, link: r.link, expiresAt: r.expiresAt }) : fail(r);
  }
  const r = a.action === "contact" ? await updatePortalContact(id, a, auth.user) : await setPortalAccountEnabled(id, a.action === "enable", auth.user);
  return r.ok ? ok() : fail(r);
}
