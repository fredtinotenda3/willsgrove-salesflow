import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { prisma } from "@/lib/prisma";
import { createOrderFromInvoice, removeOrderFromInvoice } from "@/lib/invoice-first/order-from-invoice";

/**
 * Milestone 85: an order for a SAP invoice that never had one.
 *   POST   /api/invoice-reconciliation/[id]/create-order  body: { reason }  creates it, compared and ready to dispatch
 *   DELETE /api/invoice-reconciliation/[id]/create-order  takes it away again while its goods are still here
 */
export const maxDuration = 60;
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.object({ reason: z.string().max(500).nullable() }).strict();
const fail = (status: number, message: string) => NextResponse.json({ success: false, message }, { status });

async function guard(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return { ok: false as const, response: fail(403, csrf.message) };
  const auth = await requireUserOrResponse();
  if (!auth.ok) return { ok: false as const, response: auth.response };
  const { id } = await context.params;
  if (!isValidId(id)) return { ok: false as const, response: fail(400, "Invalid invoice id.") };
  return { ok: true as const, id, actor: { id: auth.user.id, role: auth.user.role } };
}

export async function POST(request: NextRequest, context: RouteContext) {
  const g = await guard(request, context);
  if (!g.ok) return g.response;
  const body = await readJsonObject(request);
  if (!body.ok) return fail(400, body.message);
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail(400, "Invalid request.");
  try {
    const r = await createOrderFromInvoice(g.id, parsed.data.reason, g.actor);
    return r.ok ? NextResponse.json({ success: true, orderId: r.orderId, reference: r.reference }) : fail(r.status, r.message);
  } catch (error) {
    console.error("[order-from-invoice] failed", error instanceof Error ? error.message : "unknown error");
    return fail(500, "The order could not be created. Nothing was changed.");
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const g = await guard(request, context);
  if (!g.ok) return g.response;
  try {
    const invoice = await prisma.sapInvoice.findUnique({ where: { id: g.id }, select: { assignedOrderId: true } });
    if (!invoice?.assignedOrderId) return fail(409, "This invoice is not on an order.");
    const r = await removeOrderFromInvoice(invoice.assignedOrderId, g.actor);
    return r.ok ? NextResponse.json({ success: true, reference: r.reference }) : fail(r.status, r.message);
  } catch (error) {
    console.error("[order-from-invoice] undo failed", error instanceof Error ? error.message : "unknown error");
    return fail(500, "The order could not be removed. Nothing was changed.");
  }
}
