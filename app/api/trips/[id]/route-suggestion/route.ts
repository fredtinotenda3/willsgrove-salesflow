import type { NextRequest } from "next/server";
import { z } from "zod";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { suggestTripStopOrder } from "@/lib/maps/trip-route";

/** Milestone 17B -- stop-order suggestion (read-only; POST for the CSRF check and no caching). */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], z.object({}), async (_input, _user, ids) => {
    const result = await suggestTripStopOrder(ids.id);
    return result.ok ? { ...result, ok: true as const } : { ok: false as const, status: 409, message: result.message };
  });
}
