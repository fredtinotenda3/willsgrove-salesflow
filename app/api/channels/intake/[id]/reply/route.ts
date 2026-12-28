import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { sendStaffReply } from "@/lib/assistant/messages";
import { fail, ok } from "@/lib/portal/http";

const schema = z.object({ key: z.string().regex(/^[A-Za-z0-9-]{8,64}$/), text: z.string().trim().min(1).max(10_000) });

/** POST /api/channels/intake/[id]/reply -- Milestone 70: a person sends the reply, over the channel the message came by. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!isValidId(id) || !parsed.success) return fail({ status: 400, message: "Write the reply first." });
  try {
    const r = await sendStaffReply(id, parsed.data, auth.user.id);
    return r.ok ? ok({ sent: r.sent }) : fail(r);
  } catch (error) {
    console.error("Sending a reply failed:", error);
    return fail({ status: 500, message: "The reply could not be sent." });
  }
}
