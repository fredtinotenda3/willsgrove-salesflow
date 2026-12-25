import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { readJsonObject } from "@/lib/http";
import { acceptPortalLink } from "@/lib/portal/accounts";
import { createPortalSession, setPortalCookie } from "@/lib/portal/session";
import { clientIp, fail, ok } from "@/lib/portal/http";

/** POST /api/portal/link -- Milestone 54: use an invitation or reset link once, choose a password, and sign in. */
const schema = z.object({ token: z.string().max(100), kind: z.enum(["INVITE", "RESET"]), password: z.string().max(256) }).strict();

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  const ip = clientIp(request);
  const r = await acceptPortalLink(parsed.data.token, parsed.data.kind, parsed.data.password, ip);
  if (!r.ok) return fail(r);
  const { cookieValue, expiresAt } = await createPortalSession({ accountId: r.accountId, userAgent: request.headers.get("user-agent"), ipAddress: ip });
  const response = ok();
  setPortalCookie(response, cookieValue, expiresAt);
  return response;
}
