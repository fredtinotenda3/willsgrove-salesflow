import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isValidId, readJsonObject } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { decimalString, optionalDecimalString } from "@/lib/order-validation";
import { deleteOrderLine, updateOrderLine } from "@/lib/order-editing";

type RouteContext = { params: Promise<{ id: string; lineId: string }> };

const patchSchema = z
  .object({
    originalProductDescription: z.string().trim().min(1, "Description is required.").max(500).optional(),
    productId: z.string().trim().min(1).max(64).nullable().optional(),
    sapItemCodeSnapshot: z.string().trim().max(50).nullable().optional(),
    requestedQuantity: decimalString.optional(),
    requestedUnitCode: z.string().trim().toUpperCase().min(1, "Unit is required.").max(20).optional(),
    customerUnitPrice: optionalDecimalString,
    salesNotes: z.string().trim().max(1000).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

async function guard(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return { error: NextResponse.json({ success: false, message: csrf.message }, { status: 403 }) } as const;
  const auth = await requireUserOrResponse();
  if (!auth.ok) return { error: auth.response } as const;
  const { id, lineId } = await context.params;
  if (!isValidId(id) || !isValidId(lineId)) return { error: NextResponse.json({ success: false, message: "Invalid id." }, { status: 400 }) } as const;
  return { id, lineId, userId: auth.user.id } as const;
}

/** PATCH /api/orders/[id]/lines/[lineId] -- correct one line (rules: lib/order-editing.ts). */
export async function PATCH(request: NextRequest, context: RouteContext) {
  const g = await guard(request, context);
  if ("error" in g) return g.error;
  const body = await readJsonObject(request);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const parsed = patchSchema.safeParse(body.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ success: false, message: issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request." }, { status: 400 });
  }
  try {
    const result = await updateOrderLine(g.id, g.lineId, parsed.data, g.userId);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Order line update failed:", error);
    return NextResponse.json({ success: false, message: "Unable to save the line." }, { status: 500 });
  }
}

/** DELETE /api/orders/[id]/lines/[lineId] -- remove one line (body: { reason? }). */
export async function DELETE(request: NextRequest, context: RouteContext) {
  const g = await guard(request, context);
  if ("error" in g) return g.error;
  const raw = await request.text().catch(() => "");
  let reason: string | null = null;
  if (raw.trim()) {
    let json: unknown;
    try {
      json = JSON.parse(raw.slice(0, 2000));
    } catch {
      return NextResponse.json({ success: false, message: "Invalid JSON body." }, { status: 400 });
    }
    const parsed = z.object({ reason: z.string().trim().max(500).nullable().optional() }).safeParse(json);
    if (!parsed.success) return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
    reason = parsed.data.reason || null;
  }
  try {
    const result = await deleteOrderLine(g.id, g.lineId, reason, g.userId);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Order line delete failed:", error);
    return NextResponse.json({ success: false, message: "Unable to remove the line." }, { status: 500 });
  }
}
