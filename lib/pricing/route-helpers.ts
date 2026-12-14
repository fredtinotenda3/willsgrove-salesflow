import "server-only";
import type { NextRequest } from "next/server";
import type { z } from "zod";
import { readJsonObject } from "@/lib/http";
import { guardPrices, type PriceGuard } from "@/lib/pricing/guard";
import type { Result } from "@/lib/pricing/price-admin";

export function json(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function resultResponse<T extends object>(result: Result<T>): Response {
  return result.ok ? json({ success: true, ...result }) : json({ success: false, message: result.message }, result.status);
}

/** Guarded, validated JSON mutation: CSRF + permission + body shape, then the handler. */
export async function priceMutation<S extends z.ZodType>(request: NextRequest, schema: S, handler: (input: z.output<S>, actorId: string) => Promise<Response>, maxChars = 20000): Promise<Response> {
  const guard: PriceGuard = await guardPrices(request, "edit");
  if (!guard.ok) return guard.response;
  const body = await readJsonObject(request, maxChars);
  if (!body.ok) return json({ success: false, message: body.message }, 400);
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return json({ success: false, message: parsed.error.issues[0]?.message ?? "Invalid request." }, 400);
  try {
    return await handler(parsed.data, guard.actor.id);
  } catch (error) {
    console.error("[prices] request failed", error instanceof Error ? error.message : "unknown error");
    return json({ success: false, message: "Something went wrong. Nothing was changed." }, 500);
  }
}
