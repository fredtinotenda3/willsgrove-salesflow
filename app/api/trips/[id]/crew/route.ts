import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { changeTripCrewSchema } from "@/lib/trips/validation";
import { changeTripCrew } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** PATCH /api/trips/[id]/crew -- change vehicle, driver or assistant on the trip and its dispatches. */
export async function PATCH(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], changeTripCrewSchema, (input, user, ids) => changeTripCrew(ids.id, input, user.id));
}
