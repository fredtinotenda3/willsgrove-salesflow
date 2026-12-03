import "server-only";
import type { NextRequest } from "next/server";
import type { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import type { AuthenticatedUser } from "@/lib/auth/session";
import { isValidId, MAX_JSON_BODY_CHARS, readJsonObject } from "@/lib/http";
import { requireManagementReportAccess } from "@/lib/reporting/access";

/**
 * Milestone 17B -- one guard for every management-data mutation (product
 * costs, fuel prices, vehicle cost rates, depots, corridors, customer pins):
 * CSRF origin check -> SALES_MANAGER/ADMINISTRATOR (re-read from the
 * database, never trusted from the UI) -> id validation -> bounded JSON body
 * -> zod parsing -> generic 500 that never echoes internals.
 *
 * Cost and margin data is management-only everywhere it appears, so the
 * people who maintain it are the people who may read it.
 */
export type MutationResult<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; message: string };

export async function managementMutation<S extends z.ZodType, T extends object>(
  request: NextRequest,
  params: Promise<Record<string, string>> | null,
  idKeys: string[],
  schema: S,
  handler: (input: z.infer<S>, user: AuthenticatedUser, ids: Record<string, string>) => Promise<MutationResult<T>>,
  maxChars: number = MAX_JSON_BODY_CHARS
): Promise<Response> {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireManagementReportAccess();
  if (!auth.ok) return auth.response;
  const raw = params ? await params : {};
  const ids: Record<string, string> = {};
  for (const key of idKeys) {
    const value = raw[key];
    if (!value || !isValidId(value)) return Response.json({ success: false, message: "Invalid id." }, { status: 400 });
    ids[key] = value;
  }
  const body = await readJsonObject(request, maxChars);
  if (!body.ok) return Response.json({ success: false, message: body.message }, { status: 400 });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path.join(".") || "_"] ??= issue.message;
    return Response.json({ success: false, message: parsed.error.issues[0]?.message ?? "Invalid request.", fieldErrors }, { status: 400 });
  }
  try {
    return toResponse(await handler(parsed.data, auth.user, ids));
  } catch (error) {
    console.error("[management] mutation failed", error instanceof Error ? error.message : "unknown error");
    return Response.json({ success: false, message: "The operation failed. Nothing was changed." }, { status: 500 });
  }
}

export function toResponse<T extends object>(result: MutationResult<T>): Response {
  if (!result.ok) return Response.json({ success: false, message: result.message }, { status: result.status });
  const { ok: _ok, ...rest } = result as { ok: true } & T;
  void _ok;
  return Response.json({ success: true, ...rest });
}
