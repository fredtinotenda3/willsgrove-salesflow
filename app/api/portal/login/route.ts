import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { readJsonObject } from "@/lib/http";
import { verifyPortalLogin } from "@/lib/portal/accounts";
import { createPortalSession, setPortalCookie } from "@/lib/portal/session";
import { clientIp, fail, ok } from "@/lib/portal/http";

/** POST /api/portal/login -- Milestone 54: customer portal sign-in. Rate limited in the database; same answer for an unknown email or a wrong password. */
const schema = z.object({ email: z.string().max(254), password: z.string().max(256) }).strict();

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Enter your email and password." });
  const ip = clientIp(request);
  const r = await verifyPortalLogin(parsed.data.email, parsed.data.password, ip);
  if (!r.ok) return fail(r);
  const { cookieValue, expiresAt } = await createPortalSession({ accountId: r.accountId, userAgent: request.headers.get("user-agent"), ipAddress: ip });
  const response = ok();
  setPortalCookie(response, cookieValue, expiresAt);
  return response;
}
