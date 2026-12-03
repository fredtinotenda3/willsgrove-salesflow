import type { NextRequest } from "next/server";
import { z } from "zod";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { consolidationCandidates } from "@/lib/maps/trip-route";

/** Milestone 17B -- ready-to-dispatch orders ranked by the extra estimated km of adding them to this trip. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], z.object({ includeDemo: z.boolean().default(false) }), async (input, _user, ids) => {
    const result = await consolidationCandidates(ids.id, input.includeDemo);
    return result.ok ? { ...result, ok: true as const } : { ok: false as const, status: 409, message: result.message };
  });
}
