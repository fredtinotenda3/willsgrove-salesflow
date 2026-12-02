import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { settleTripSchema } from "@/lib/trips/validation";
import { settleTrip } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/settle -- actual spend, cash returned; settler must not be the issuer (admin override audited). */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], settleTripSchema, (input, user, ids) => settleTrip(ids.id, input, user.id));
}
