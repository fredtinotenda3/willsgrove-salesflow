import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { readJsonObject } from "@/lib/http";
import { reopenComparisons } from "@/lib/invoice-first/reopen";

/** POST /api/invoicing/reopen (M59) -- reset confirmed comparisons. The permission is checked in the service. */
const schema = z.object({ orderIds: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)).min(1).max(200), reason: z.string().max(500) }).strict();

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const body = await readJsonObject(request);
  if (!body.ok) return Response.json({ success: false, message: body.message }, { status: 400 });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return Response.json({ success: false, message: "Choose the orders and give a reason." }, { status: 400 });
  try {
    const r = await reopenComparisons(parsed.data.orderIds, parsed.data.reason, { id: auth.user.id, role: auth.user.role });
    if (!r.ok) return Response.json({ success: false, message: r.message }, { status: r.status });
    return Response.json({ success: true, reopened: r.reopened, refused: r.refused, lostSalesRemoved: r.lostSalesRemoved }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Resetting comparisons failed:", error);
    return Response.json({ success: false, message: "Unable to reset the comparisons." }, { status: 500 });
  }
}
