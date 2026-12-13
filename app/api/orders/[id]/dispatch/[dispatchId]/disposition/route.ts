import { NextRequest, NextResponse } from "next/server";
import { isValidId } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { readJsonObject } from "@/lib/http";
import { recordDispositionSchema } from "@/lib/contribution/disposition";
import { getDispositionLines, recordDisposition } from "@/lib/contribution/disposition-service";

type RouteContext = { params: Promise<{ id: string; dispatchId: string }> };

/**
 * Milestone 19C -- what happened to rejected goods.
 * GET  lists the rejected lines of a delivery with their disposition.
 * POST records, per line, how much of the rejected quantity was thrown away
 *      (the rest was resold or returned to stock). Any signed-in user, the
 *      same posture as recording the delivery itself.
 */
export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id, dispatchId } = await context.params;
  if (!isValidId(id) || !isValidId(dispatchId)) return NextResponse.json({ success: false, message: "Invalid id." }, { status: 400 });
  try {
    const result = await getDispositionLines(id, dispatchId);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    return NextResponse.json({ success: true, lines: result.lines });
  } catch (error) {
    console.error("GET disposition failed", error);
    return NextResponse.json({ success: false, message: "Could not load the disposition." }, { status: 500 });
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id, dispatchId } = await context.params;
  if (!isValidId(id) || !isValidId(dispatchId)) return NextResponse.json({ success: false, message: "Invalid id." }, { status: 400 });
  const body = await readJsonObject(request, 20_000);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const parsed = recordDispositionSchema.safeParse(body.body);
  if (!parsed.success) return NextResponse.json({ success: false, message: parsed.error.issues[0]?.message ?? "Invalid request." }, { status: 400 });
  try {
    const result = await recordDisposition(id, dispatchId, auth.user.id, parsed.data);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    return NextResponse.json({ success: true, recorded: result.recorded });
  } catch (error) {
    console.error("POST disposition failed", error);
    return NextResponse.json({ success: false, message: "The disposition was not saved." }, { status: 500 });
  }
}
