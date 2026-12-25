import { after, NextRequest, NextResponse } from "next/server";
import { graphConfig, ingestGraphMessage, messageIdsFromNotifications } from "@/lib/channels/email/graph-mailbox";

/**
 * POST /api/channels/email/graph -- M56: Microsoft Graph change notifications for the orders mailbox.
 *
 * Not behind a staff session (the caller is Microsoft's service). Authenticity: every notification must carry our
 * clientState secret (GRAPH_WEBHOOK_SECRET), compared in constant time; anything else is ignored. The email itself
 * is then fetched from Graph with our own credentials -- nothing in the notification body is trusted beyond the id.
 *
 * Graph expects an answer within a few seconds, so the emails are read after the response (next/server `after`);
 * a notification that fails is caught by the daily catch-up read.
 */
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  // Subscription handshake: Graph sends ?validationToken=... and expects it back as plain text within 10 seconds.
  const token = request.nextUrl.searchParams.get("validationToken");
  if (token !== null) {
    return new NextResponse(token.slice(0, 1000), { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const cfg = graphConfig();
  if (!cfg) return NextResponse.json({ success: false, message: "Not configured." }, { status: 503 });
  const raw = await request.text();
  if (raw.length > 1_000_000) return NextResponse.json({ success: false, message: "Too large." }, { status: 413 });
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ success: false, message: "Invalid JSON." }, { status: 400 });
  }
  const ids = messageIdsFromNotifications(payload, cfg);
  if (ids.length) {
    after(async () => {
      for (const id of ids) {
        await ingestGraphMessage(cfg, id).catch((error) => console.error("Orders mailbox: recording a notified email failed:", error instanceof Error ? error.message : error));
      }
    });
  }
  return NextResponse.json({ success: true }, { status: 202 });
}
