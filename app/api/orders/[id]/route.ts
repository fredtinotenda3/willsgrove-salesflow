import { linkInvoicesOfOrder } from "@/lib/invoice-reconciliation/po-link";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isValidId, readJsonObject } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { dateOnlyString } from "@/lib/order-validation";
import { updateOrderHeader } from "@/lib/order-editing";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { getOrderById } from "@/lib/order-queries";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  try {
    const { id } = await context.params;
    if (!isValidId(id)) {
      return NextResponse.json({ success: false, message: "Invalid order id." }, { status: 400 });
    }

    const order = await getOrderById(id);
    if (!order) {
      return NextResponse.json({ success: false, message: "Order not found." }, { status: 404 });
    }

    return NextResponse.json({ success: true, order }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Order load failed:", error);
    return NextResponse.json({ success: false, message: "Unable to load the order." }, { status: 500 });
  }
}

const headerPatchSchema = z
  .object({
    customerId: z.string().trim().min(1).max(64).optional(),
    customerPoReference: z.string().trim().max(100).nullable().optional(),
    orderDate: dateOnlyString,
    requestedDeliveryDate: dateOnlyString,
    deliveryAddress: z.string().trim().max(500).nullable().optional(),
    internalNotes: z.string().trim().max(2000).nullable().optional(),
    reason: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

/**
 * PATCH /api/orders/[id] -- correct the order's details (customer, PO
 * reference, dates, delivery address, internal notes). What may change at
 * the order's current stage is decided by lib/order-editing.ts.
 */
export async function PATCH(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid order id." }, { status: 400 });

  const body = await readJsonObject(request);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const parsed = headerPatchSchema.safeParse(body.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ success: false, message: issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request." }, { status: 400 });
  }
  const patch = { ...parsed.data, customerPoReference: parsed.data.customerPoReference || null, deliveryAddress: parsed.data.deliveryAddress || null, internalNotes: parsed.data.internalNotes || null };
  for (const key of ["customerPoReference", "deliveryAddress", "internalNotes"] as const) if (!(key in parsed.data)) delete (patch as Record<string, unknown>)[key];

  try {
    const result = await updateOrderHeader(id, patch, auth.user.id);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    if (patch.customerPoReference) await linkInvoicesOfOrder(id, auth.user.id);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Order details update failed:", error);
    return NextResponse.json({ success: false, message: "Unable to save the changes." }, { status: 500 });
  }
}
