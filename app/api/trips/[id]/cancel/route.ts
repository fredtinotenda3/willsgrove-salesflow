import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { cancelTripSchema } from "@/lib/trips/validation";
import { cancelTrip } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/cancel -- cancel a planned trip with no live dispatch and no unvoided cash. */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], cancelTripSchema, (input, user, ids) => cancelTrip(ids.id, input.reason, user.id));
}
