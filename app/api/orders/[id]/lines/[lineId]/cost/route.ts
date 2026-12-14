import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isValidId, readJsonObject } from "@/lib/http";
import { guardPrices } from "@/lib/pricing/guard";
import { optionalDecimalString } from "@/lib/order-validation";
import { setOrderLineCost } from "@/lib/order-line-cost-edit";

type RouteContext = { params: Promise<{ id: string; lineId: string }> };

const bodySchema = z.object({ unitCost: optionalDecimalString }).strict();

/**
 * PUT /api/orders/[id]/lines/[lineId]/cost -- set or clear the buying cost on
 * one order line. Needs the prices permission (checked against the database
 * on every request) and a same-site request (CSRF).
 */
export async function PUT(request: NextRequest, context: RouteContext) {
  const guard = await guardPrices(request, "edit");
  if (!guard.ok) return guard.response;
  const { id, lineId } = await context.params;
  if (!isValidId(id) || !isValidId(lineId)) return NextResponse.json({ success: false, message: "Invalid id." }, { status: 400 });
  const body = await readJsonObject(request);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const parsed = bodySchema.safeParse(body.body);
  if (!parsed.success) return NextResponse.json({ success: false, message: "Unit cost must be a number with up to 4 decimal places." }, { status: 400 });
  const value = parsed.data.unitCost == null || String(parsed.data.unitCost).trim() === "" ? null : String(parsed.data.unitCost).trim();
  try {
    const result = await setOrderLineCost(id, lineId, value, guard.actor.id);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    return NextResponse.json({ success: true, unitCost: result.unitCost }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Order line cost update failed:", error);
    return NextResponse.json({ success: false, message: "Unable to save the cost." }, { status: 500 });
  }
}
