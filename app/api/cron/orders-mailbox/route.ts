import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { checkOrdersMailbox, ensureInboxSubscription, graphConfig, notificationUrl } from "@/lib/channels/email/graph-mailbox";

/**
 * GET /api/cron/orders-mailbox -- M56: the daily orders-mailbox job (Vercel cron, CRON_SECRET). Renews the Graph
 * notification subscription (it expires after about three days) and re-reads the last 3 days of the inbox, recording
 * any email the live notifications missed. Idempotent: an email already recorded is never recorded twice.
 */
export const maxDuration = 60;

function authorised(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ success: false, message: "Not configured." }, { status: 503 });
  if (!authorised(request)) return NextResponse.json({ success: false, message: "Unauthorised." }, { status: 401 });
  const cfg = graphConfig();
  if (!cfg) return NextResponse.json({ success: false, message: "The orders mailbox is not set up (GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET)." }, { status: 503 });
  let subscription: unknown = "not configured";
  const url = notificationUrl();
  if (cfg.webhookSecret && url) {
    subscription = await ensureInboxSubscription(cfg, url).catch((error) => ({ error: error instanceof Error ? error.message : String(error) }));
  }
  try {
    const check = await checkOrdersMailbox(cfg);
    return NextResponse.json({ success: true, subscription, check }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Orders mailbox daily check failed:", error);
    return NextResponse.json({ success: false, subscription, message: error instanceof Error ? error.message : "The check failed." }, { status: 502 });
  }
}
