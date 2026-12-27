import { NextRequest } from "next/server";
import { z } from "zod";
import { isValidId, readJsonObject } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { emailHandover } from "@/lib/handover/email";

type RouteContext = { params: Promise<{ id: string; handoverId: string }> };

const MAX_RECIPIENTS = 5;

const bodySchema = z.object({
  to: z
    .string()
    .trim()
    .min(3)
    .max(500)
    .transform((value) => value.split(/[,;\s]+/).filter(Boolean)),
  note: z.string().trim().max(1000).optional(),
});

const emailSchema = z.string().email().max(254);

/**
 * POST /api/orders/[id]/handover/[handoverId]/email -- emails an
 * already-generated Excel/CSV handover to the invoice team (or anyone the
 * user types). Explicit, user-triggered, per handover; never automatic.
 *
 * Honest about configuration: with no live email provider configured
 * (CHANNEL_EMAIL_PROVIDER=live + key + from address) it answers 503 and
 * tells the user to download the file instead, rather than pretending a
 * mock send delivered anything.
 */
export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return Response.json({ success: false, message: csrf.message }, { status: 403 });
  }

  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const { id: orderId, handoverId } = await context.params;
  if (!isValidId(orderId) || !isValidId(handoverId)) {
    return Response.json({ success: false, message: "Invalid id." }, { status: 400 });
  }

  const body = await readJsonObject(request);
  if (!body.ok) {
    return Response.json({ success: false, message: body.message }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body.body);
  if (!parsed.success) {
    return Response.json({ success: false, message: "Enter at least one recipient email address." }, { status: 400 });
  }
  const recipients = [...new Set(parsed.data.to.map((address) => address.toLowerCase()))];
  if (recipients.length === 0 || recipients.length > MAX_RECIPIENTS) {
    return Response.json({ success: false, message: `Enter between 1 and ${MAX_RECIPIENTS} recipient addresses.` }, { status: 400 });
  }
  const invalid = recipients.find((address) => !emailSchema.safeParse(address).success);
  if (invalid) {
    return Response.json({ success: false, message: `"${invalid}" is not a valid email address.` }, { status: 400 });
  }

  const sent = await emailHandover({ orderId, handoverId, recipients, note: parsed.data.note, actor: user });
  if (!sent.ok) return Response.json({ success: false, message: sent.message }, { status: sent.status });
  return Response.json({ success: true, sentTo: recipients }, { headers: { "Cache-Control": "no-store" } });
}
