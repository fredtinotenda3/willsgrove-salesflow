import { NextRequest } from "next/server";
import { isValidId, readJsonObject, MAX_LINE_ITEMS_JSON_BODY_CHARS } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { deliverWithoutTrip, deliverWithoutTripSchema } from "@/lib/invoice-first/deliver-without-trip";

type RouteContext = { params: Promise<{ id: string }> };

/**
 * POST /api/orders/[id]/deliver-without-trip (M57) -- the customer collected, or our own transport delivered with no
 * trip recorded. Any signed-in staff user, the same posture as dispatching and recording a delivery.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return Response.json({ success: false, message: "Invalid order id." }, { status: 400 });

  const body = await readJsonObject(request, MAX_LINE_ITEMS_JSON_BODY_CHARS);
  if (!body.ok) return Response.json({ success: false, message: body.message }, { status: 400 });
  const parsed = deliverWithoutTripSchema.safeParse(body.body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return Response.json({ success: false, message: first?.message ?? "Invalid request.", fieldErrors: parsed.error.flatten().fieldErrors }, { status: 400 });
  }
  try {
    const result = await deliverWithoutTrip(id, auth.user.id, parsed.data);
    if (!result.ok) return Response.json({ success: false, message: result.message }, { status: result.status });
    return Response.json({ success: true, ...result }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Delivered-without-trip failed:", error);
    return Response.json({ success: false, message: "Unable to record this delivery." }, { status: 500 });
  }
}
