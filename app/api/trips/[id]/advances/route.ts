import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { recordAdvanceSchema } from "@/lib/trips/validation";
import { recordTripAdvances } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/advances -- record cash advance lines (trip-cash permission). */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], recordAdvanceSchema, (input, user, ids) => recordTripAdvances(ids.id, input, user.id));
}
