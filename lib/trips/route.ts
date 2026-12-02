import "server-only";
import type { NextRequest } from "next/server";
import type { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import type { AuthenticatedUser } from "@/lib/auth/session";
import { isValidId, MAX_JSON_BODY_CHARS, readJsonObject } from "@/lib/http";
import type { TripResult } from "@/lib/trips/service";

/**
 * Milestone 17A -- one guard for every trip mutation route: CSRF origin
 * check, signed-in user (role and trip-cash rules are enforced in
 * lib/trips/service.ts, where they cannot be bypassed by another caller),
 * id validation, bounded JSON body, zod parsing, and a generic 500 that
 * never echoes internals.
 */
export async function tripMutation<S extends z.ZodType, T extends object>(
  request: NextRequest,
  params: Promise<Record<string, string>>,
  idKeys: string[],
  schema: S,
  handler: (input: z.infer<S>, user: AuthenticatedUser, ids: Record<string, string>) => Promise<TripResult<T>>
): Promise<Response> {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const raw = await params;
  const ids: Record<string, string> = {};
  for (const key of idKeys) {
    const value = raw[key];
    if (!value || !isValidId(value)) return Response.json({ success: false, message: "Invalid id." }, { status: 400 });
    ids[key] = value;
  }
  const body = await readJsonObject(request, MAX_JSON_BODY_CHARS);
  if (!body.ok) return Response.json({ success: false, message: body.message }, { status: 400 });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path.join(".") || "_"] ??= issue.message;
    return Response.json({ success: false, message: parsed.error.issues[0]?.message ?? "Invalid request.", fieldErrors }, { status: 400 });
  }
  try {
    const result = await handler(parsed.data, auth.user, ids);
    if (!result.ok) return Response.json({ success: false, message: result.message }, { status: result.status });
    const { ok: _ok, ...rest } = result as { ok: true } & T;
    void _ok;
    return Response.json({ success: true, ...rest });
  } catch (error) {
    console.error("[trips] mutation failed", error instanceof Error ? error.message : "unknown error");
    return Response.json({ success: false, message: "The operation failed. Nothing was changed." }, { status: 500 });
  }
}
