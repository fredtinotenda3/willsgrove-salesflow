import { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { PORTAL_COOKIE_NAME, clearPortalCookie, resolvePortalSession, revokePortalSession } from "@/lib/portal/session";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/portal/logout -- Milestone 54: ends the portal session on the server and clears the cookie. */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const p = await resolvePortalSession(request.cookies.get(PORTAL_COOKIE_NAME)?.value);
  if (p) await revokePortalSession(p.sessionId);
  const response = ok();
  clearPortalCookie(response);
  return response;
}
