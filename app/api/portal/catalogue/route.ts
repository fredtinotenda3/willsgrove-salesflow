import { NextRequest } from "next/server";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { searchCatalogue } from "@/lib/portal/ordering";
import { ok } from "@/lib/portal/http";

/** GET /api/portal/catalogue?q= -- Milestone 54: products the signed-in customer may order; prices only if switched on for them. */
export async function GET(request: NextRequest) {
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const r = await searchCatalogue(auth.principal, request.nextUrl.searchParams.get("q") ?? "");
  return ok(r);
}
