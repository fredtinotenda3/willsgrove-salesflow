import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { invitePortalAccount, setPortalPricesVisible } from "@/lib/portal/accounts";
import { fail, ok, siteOrigin } from "@/lib/portal/http";

/**
 * POST /api/customers/[id]/portal -- Milestone 54 (staff): invite the customer's portal login, or switch portal prices.
 * Sales managers and administrators only (checked again in lib/portal/accounts.ts).
 */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("invite"), email: z.string().max(254), name: z.string().max(120) }).strict(),
  z.object({ action: z.literal("prices"), visible: z.boolean() }).strict(),
]);

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requireUserOrResponse(["SALES_MANAGER", "ADMINISTRATOR"]);
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid customer." });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  if (parsed.data.action === "invite") {
    const r = await invitePortalAccount({ customerId: id, email: parsed.data.email, name: parsed.data.name }, auth.user, siteOrigin(request));
    return r.ok ? ok({ link: r.link, expiresAt: r.expiresAt }) : fail(r);
  }
  const r = await setPortalPricesVisible(id, parsed.data.visible, auth.user);
  return r.ok ? ok() : fail(r);
}
