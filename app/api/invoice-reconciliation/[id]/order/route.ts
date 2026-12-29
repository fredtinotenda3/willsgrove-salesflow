import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { setInvoiceOrder } from "@/lib/invoice-reconciliation/manual-actions";

/** POST /api/invoice-reconciliation/[id]/order -- Milestone 77: put a verified invoice on another order, or on none (body: { orderId, reason }). */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.object({ orderId: z.string().min(1).max(64).nullable(), reason: z.string().max(500) }).strict();

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid invoice id." }, { status: 400 });
  const body = await readJsonObject(request);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success || (parsed.data.orderId !== null && !isValidId(parsed.data.orderId))) return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  try {
    const r = await setInvoiceOrder(id, parsed.data.orderId, parsed.data.reason, { id: auth.user.id, role: auth.user.role });
    if (!r.ok) return NextResponse.json({ success: false, message: r.message }, { status: r.status });
    return NextResponse.json({ success: true, matchedLines: r.matchedLines });
  } catch (error) {
    console.error("Changing an invoice's order failed:", error);
    return NextResponse.json({ success: false, message: "Unable to change the order." }, { status: 500 });
  }
}
