import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isValidId } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { orderLineInputSchema } from "@/lib/order-validation";
import { addOrderLines } from "@/lib/order-amendments";

type RouteContext = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  lines: z.array(orderLineInputSchema).min(1).max(200),
  reason: z.string().trim().max(500).nullable().optional(),
});

/**
 * POST /api/orders/[id]/lines -- append items the customer added after the
 * order was created (see lib/order-amendments.ts for when this is allowed).
 * Any authenticated user, same as creating the order itself.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });

  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid order id." }, { status: 400 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return NextResponse.json({ success: false, message: issue ? `${issue.path.join(".")}: ${issue.message}` : "Invalid request." }, { status: 400 });
  }

  try {
    const result = await addOrderLines(id, parsed.data.lines, parsed.data.reason ?? null, auth.user.id);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message, code: result.code }, { status: result.status });
    return NextResponse.json({ success: true, addedLineNumbers: result.addedLineNumbers });
  } catch (error) {
    console.error("Adding order lines failed:", error);
    return NextResponse.json({ success: false, message: "Unable to add the items." }, { status: 500 });
  }
}
