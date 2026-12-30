import { linkInvoicesOfOrder } from "@/lib/invoice-reconciliation/po-link";
import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { acceptPortalOrder, rejectPortalOrder } from "@/lib/portal/acceptance";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/orders/[id]/acceptance -- Milestone 54 (staff): accept a portal order, or reject it with a reason the customer will see. */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("accept"), salespersonId: z.string().max(64).optional() }).strict(),
  z.object({ decision: z.literal("reject"), reason: z.string().max(500), lines: z.array(z.number().int().positive()).max(200).optional() }).strict(),
]);

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid order." });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  const r = parsed.data.decision === "accept" ? await acceptPortalOrder(id, auth.user, { salespersonId: parsed.data.salespersonId }) : await rejectPortalOrder(id, parsed.data.reason, auth.user, parsed.data.lines ?? []);
  if (r.ok && parsed.data.decision === "accept") await linkInvoicesOfOrder(id, auth.user.id);
  return r.ok ? ok() : fail(r);
}
