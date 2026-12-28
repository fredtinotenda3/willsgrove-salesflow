import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { fail, ok } from "@/lib/portal/http";
import { isValidId } from "@/lib/http";
import { answerQuotation } from "@/lib/portal/quotations";

const schema = z.object({ accept: z.boolean(), reason: z.string().trim().max(1000).optional() });

/** POST /api/portal/quotations/[id]/answer -- Milestone 70: the customer accepts or declines their own quotation. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!isValidId(id) || !parsed.success) return fail({ status: 400, message: "Invalid answer." });
  try {
    const r = await answerQuotation(auth.principal, id, parsed.data);
    return r.ok ? ok() : fail(r);
  } catch (error) {
    console.error("Portal quotation answer failed:", error);
    return fail({ status: 500, message: "Your answer could not be saved. Try again." });
  }
}
