import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { PORTAL_COOKIE_NAME, resolvePortalSession, type PortalPrincipal } from "./session";

/**
 * Milestone 54 -- the only way portal pages and portal APIs learn who is calling. They read the portal cookie and
 * nothing else: a staff session is not a portal session, and lib/auth/current-user.ts never reads this cookie.
 * The customer every portal query is scoped to comes from here, never from the request.
 */
export async function currentPortalPrincipal(): Promise<PortalPrincipal | null> {
  const store = await cookies();
  return resolvePortalSession(store.get(PORTAL_COOKIE_NAME)?.value);
}

export async function requirePortalPage(): Promise<PortalPrincipal> {
  const p = await currentPortalPrincipal();
  if (!p) redirect("/portal/login");
  return p;
}

export async function requirePortalOrResponse(): Promise<{ ok: true; principal: PortalPrincipal } | { ok: false; response: NextResponse }> {
  const p = await currentPortalPrincipal();
  if (!p) return { ok: false, response: NextResponse.json({ success: false, message: "Please sign in." }, { status: 401 }) };
  return { ok: true, principal: p };
}
