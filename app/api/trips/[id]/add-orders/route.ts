import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { addOrdersSchema } from "@/lib/trips/plan-core";
import { autoRouteTrip } from "@/lib/trips/auto-plan";
import { addOrdersToTrip } from "@/lib/trips/plan";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/add-orders -- Milestone 19A "Add invoice": more invoiced orders on a trip that has not departed. */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], addOrdersSchema, async (input, user, ids) => {
    const r = await addOrdersToTrip(ids.id, input.orderIds, user.id);
    if (r.ok) await autoRouteTrip(ids.id, user.id);
    return r;
  });
}
