import { linkInvoicesOfOrder } from "@/lib/invoice-reconciliation/po-link";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isValidId, readJsonObject } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { applyCustomerChange, previewCustomerChange } from "@/lib/order-customer-change";
import { MAX_REASON_LENGTH } from "@/lib/order-customer-change-core";

/**
 * Milestone 48 (redesign Stage 4) -- change an order's customer.
 *   GET  ?customerId=   preview: old and new customer, locations, per-line prices, warnings, or why it is blocked
 *   POST                apply, in one transaction (see lib/order-customer-change.ts)
 * Who may do it, and when, is decided on the server for both calls.
 */
type RouteContext = { params: Promise<{ id: string }> };
const noStore = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const customerId = request.nextUrl.searchParams.get("customerId") ?? "";
  if (!isValidId(id) || !isValidId(customerId)) return NextResponse.json({ success: false, message: "Invalid order or customer id." }, { status: 400, headers: noStore });
  try {
    const result = await previewCustomerChange(id, customerId, { id: auth.user.id, role: auth.user.role });
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status, headers: noStore });
    return NextResponse.json({ success: true, preview: result.preview }, { headers: noStore });
  } catch (error) {
    console.error("Customer change preview failed:", error);
    return NextResponse.json({ success: false, message: "Unable to prepare the preview." }, { status: 500, headers: noStore });
  }
}

const applySchema = z
  .object({
    customerId: z.string().trim().min(1).max(64),
    customerLocationId: z.string().trim().min(1).max(64).nullable(),
    deliveryAddress: z.string().trim().max(500).nullable(),
    reprice: z.boolean(),
    reason: z.string().trim().max(MAX_REASON_LENGTH),
    expectedUpdatedAt: z.string().datetime(),
  })
  .strict();

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid order id." }, { status: 400 });

  const body = await readJsonObject(request);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const parsed = applySchema.safeParse(body.body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ success: false, message: issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "Invalid request." }, { status: 400 });
  }
  if (!isValidId(parsed.data.customerId) || (parsed.data.customerLocationId !== null && !isValidId(parsed.data.customerLocationId))) {
    return NextResponse.json({ success: false, message: "Invalid customer or location id." }, { status: 400 });
  }

  try {
    const result = await applyCustomerChange(id, parsed.data, { id: auth.user.id, role: auth.user.role });
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    if (result.changed) await linkInvoicesOfOrder(id, auth.user.id);
    return NextResponse.json({ success: true, changed: result.changed, repricedLines: result.repricedLines, aliasTaught: result.aliasTaught });
  } catch (error) {
    console.error("Customer change failed:", error);
    return NextResponse.json({ success: false, message: "Unable to change the customer." }, { status: 500 });
  }
}
