import "server-only";
import { NextRequest, NextResponse } from "next/server";

/** Milestone 54 -- small helpers shared by the portal routes. */
export function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return forwarded ? forwarded.split(",")[0]!.trim().slice(0, 100) : "unknown";
}

export function fail(r: { status: number; message: string }) {
  return NextResponse.json({ success: false, message: r.message }, { status: r.status, headers: { "Cache-Control": "no-store" } });
}

export function ok(body: Record<string, unknown> = {}) {
  return NextResponse.json({ success: true, ...body }, { headers: { "Cache-Control": "no-store" } });
}

/** Links shown to staff point at the configured site address (also what CSRF checks against). */
export function siteOrigin(request: NextRequest): string {
  return process.env.APP_BASE_URL || request.nextUrl.origin;
}
