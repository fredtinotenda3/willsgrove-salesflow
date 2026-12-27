import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { fail, ok } from "@/lib/portal/http";
import { confirmCustomerPrice, PRICE_SAVES } from "@/lib/portal/price-check";

/** POST /api/orders/[id]/lines/[lineId]/price-check -- Milestone 66 (staff): settle a price the customer wrote in the portal. */
type RouteContext = { params: Promise<{ id: string; lineId: string }> };
const schema = z.object({ price: z.string().trim().min(1).max(20), save: z.enum(PRICE_SAVES) }).strict();

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id, lineId } = await context.params;
  if (!isValidId(id) || !isValidId(lineId)) return fail({ status: 400, message: "Invalid order line." });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid request." });
  const r = await confirmCustomerPrice(id, lineId, parsed.data, auth.user);
  return r.ok ? ok() : fail(r);
}
