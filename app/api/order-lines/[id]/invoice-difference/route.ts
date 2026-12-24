import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { recordDifferenceReason } from "@/lib/invoice-differences/service";

/**
 * POST /api/order-lines/[id]/invoice-difference -- Milestone 51: record why an order line's invoiced quantity
 * differs from what was picked (body: { reason, note }). Appends; earlier reasons stay as history.
 */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.object({ reason: z.string().max(60), note: z.string().max(500).nullable() }).strict();

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid order line id." }, { status: 400 });
  const body = await readJsonObject(request);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  try {
    const r = await recordDifferenceReason(id, parsed.data.reason, parsed.data.note, { id: auth.user.id, role: auth.user.role });
    if (!r.ok) return NextResponse.json({ success: false, message: r.message }, { status: r.status });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Record invoice difference failed:", error);
    return NextResponse.json({ success: false, message: "Unable to save the reason." }, { status: 500 });
  }
}
