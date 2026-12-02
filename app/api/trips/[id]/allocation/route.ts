import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { allocationMethodSchema } from "@/lib/trips/validation";
import { setTripAllocationMethod } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/trips/[id]/allocation -- how the trip's cost is split across its orders. */
export async function PATCH(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], allocationMethodSchema, (input, user, ids) => setTripAllocationMethod(ids.id, input.method, input.reason, user.id));
}
