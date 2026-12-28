import { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { fail, ok } from "@/lib/portal/http";
import { MAX_MESSAGE_CHARS, markPortalMessagesRead, portalConversation, sendPortalMessage } from "@/lib/assistant/messages";

const schema = z.object({ key: z.string().regex(/^[A-Za-z0-9-]{8,64}$/), text: z.string().max(MAX_MESSAGE_CHARS), person: z.boolean().optional() });

/** GET /api/portal/messages -- Milestone 70: this customer's conversation; reading it marks the replies as read. */
export async function GET() {
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const messages = await portalConversation(auth.principal);
  await markPortalMessagesRead(auth.principal);
  return ok({ messages });
}

/** POST /api/portal/messages -- Milestone 70: write a message; the answer comes back in the same response. */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail({ status: 400, message: "Write a message of up to 4,000 characters." });
  try {
    const r = await sendPortalMessage(auth.principal, parsed.data);
    if (!r.ok) return fail(r);
    await markPortalMessagesRead(auth.principal);
    return ok({ messages: r.messages });
  } catch (error) {
    console.error("Portal message failed:", error);
    return fail({ status: 500, message: "Your message could not be sent. Try again." });
  }
}
