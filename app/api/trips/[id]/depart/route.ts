import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { departTripSchema } from "@/lib/trips/validation";
import { departTrip } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/depart -- the trip and all its planned dispatches leave (any signed-in user, as dispatch). */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], departTripSchema, (input, user, ids) => departTrip(ids.id, input.odometerStartKm, user.id));
}
