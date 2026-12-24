import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { cancelSapInvoice } from "@/lib/invoice-differences/service";

/** POST /api/invoice-reconciliation/[id]/cancel -- Milestone 51: record that SAP cancelled this invoice (body: { reason }). */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.object({ reason: z.string().max(500) }).strict();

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
  if (!parsed.success) return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  try {
    const r = await cancelSapInvoice(id, parsed.data.reason, { id: auth.user.id, role: auth.user.role });
    if (!r.ok) return NextResponse.json({ success: false, message: r.message }, { status: r.status });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Cancel SAP invoice failed:", error);
    return NextResponse.json({ success: false, message: "Unable to record the cancellation." }, { status: 500 });
  }
}
