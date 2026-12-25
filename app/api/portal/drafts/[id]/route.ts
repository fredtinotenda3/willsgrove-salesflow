import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { isValidId, readJsonObject } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { deleteDraft, saveDraft } from "@/lib/portal/ordering";
import { fail, ok } from "@/lib/portal/http";

/** PUT / DELETE /api/portal/drafts/[id] -- Milestone 54: save or delete one of the signed-in customer's own drafts. */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z
  .object({
    customerPoReference: z.string().max(100).nullable().optional(),
    deliveryInstructions: z.string().max(1000).nullable().optional(),
    requestedDeliveryDate: z.string().max(10).nullable().optional(),
    deliveryAddress: z.string().max(500).nullable().optional(),
    lines: z
      .array(
        z
          .object({
            productId: z.string().max(64),
            quantity: z.union([z.string().max(20), z.number()]),
            unit: z.string().max(20).nullable().optional(),
            description: z.string().max(500).nullable().optional(),
            customerPrice: z.union([z.string().max(20), z.number()]).nullable().optional(),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();

export async function PUT(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid draft." });
  const body = await readJsonObject(request);
  if (!body.ok) return fail({ status: 400, message: body.message });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success) return fail({ status: 400, message: "Invalid order details." });
  const r = await saveDraft(auth.principal, id, parsed.data);
  return r.ok ? ok() : fail(r);
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid draft." });
  const r = await deleteDraft(auth.principal, id);
  return r.ok ? ok() : fail(r);
}
