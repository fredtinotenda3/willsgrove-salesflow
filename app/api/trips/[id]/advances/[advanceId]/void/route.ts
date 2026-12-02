import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { voidSchema } from "@/lib/trips/validation";
import { voidTripAdvance } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string; advanceId: string }> };

/** POST /api/trips/[id]/advances/[advanceId]/void -- void an advance line with a reason (trip-cash permission). */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id", "advanceId"], voidSchema, (input, user, ids) => voidTripAdvance(ids.id, ids.advanceId, input.reason, user.id));
}
