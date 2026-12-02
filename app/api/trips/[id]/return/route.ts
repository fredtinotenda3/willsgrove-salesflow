import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { returnTripSchema } from "@/lib/trips/validation";
import { recordTripReturn } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/return -- record the truck's return (all deliveries must be recorded first). */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], returnTripSchema, (input, user, ids) => recordTripReturn(ids.id, input.odometerEndKm, user.id));
}
