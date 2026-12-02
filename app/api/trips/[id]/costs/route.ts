import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { costLineSchema } from "@/lib/trips/validation";
import { addTripCostLine } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/costs -- a cost not paid from the advance (ACTUAL amount, or STANDARD quantity x rate). */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], costLineSchema, (input, user, ids) => addTripCostLine(ids.id, input, user.id));
}
