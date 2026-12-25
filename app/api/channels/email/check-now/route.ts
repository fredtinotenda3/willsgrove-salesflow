import { NextRequest, NextResponse } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { checkOrdersMailbox, graphConfig } from "@/lib/channels/email/graph-mailbox";

/** POST /api/channels/email/check-now -- M56: "Check the orders mailbox now" (sales managers and administrators). */
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse(["SALES_MANAGER", "ADMINISTRATOR"]);
  if (!auth.ok) return auth.response;
  const cfg = graphConfig();
  if (!cfg) return NextResponse.json({ success: false, message: "The orders mailbox is not connected yet. See docs/integrations/ORDERS-MAILBOX.md." }, { status: 503 });
  try {
    const check = await checkOrdersMailbox(cfg);
    return NextResponse.json({ success: true, mailbox: cfg.mailbox, check }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Orders mailbox check failed:", error);
    return NextResponse.json({ success: false, message: error instanceof Error ? error.message : "The check failed." }, { status: 502 });
  }
}
