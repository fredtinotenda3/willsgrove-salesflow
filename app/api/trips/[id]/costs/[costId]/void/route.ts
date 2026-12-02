import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { voidSchema } from "@/lib/trips/validation";
import { voidTripCostLine } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string; costId: string }> };

/** POST /api/trips/[id]/costs/[costId]/void */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id", "costId"], voidSchema, (input, user, ids) => voidTripCostLine(ids.id, ids.costId, input.reason, user.id));
}
