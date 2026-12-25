import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { runAgeingCheck } from "@/lib/invoice-ageing/service";

/**
 * GET /api/cron/invoice-ageing -- Milestone 52. Called by Vercel Cron (vercel.json), which sends
 * "Authorization: Bearer <CRON_SECRET>". Closed when CRON_SECRET is not set: nobody can trigger it then.
 * Running it twice is harmless; reminders are unique per order, level and clock start.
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
  try {
    const result = await runAgeingCheck("CRON");
    return NextResponse.json({ success: true, result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Invoice ageing cron failed:", error);
    return NextResponse.json({ success: false, message: "The check failed; it is recorded on its run." }, { status: 500 });
  }
}
