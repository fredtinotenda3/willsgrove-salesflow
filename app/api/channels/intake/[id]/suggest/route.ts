import { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { suggestReply } from "@/lib/assistant/messages";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/channels/intake/[id]/suggest -- Milestone 70: the assistant prepares a reply from the customer's records. Nothing is sent. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid message id." });
  try {
    const r = await suggestReply(id, auth.user.id);
    return r.ok ? ok({ draft: r.draft, because: r.because }) : fail(r);
  } catch (error) {
    console.error("Preparing a reply failed:", error);
    return fail({ status: 500, message: "A reply could not be prepared. Write it yourself, or try again." });
  }
}
