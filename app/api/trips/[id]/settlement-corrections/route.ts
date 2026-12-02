import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { settlementCorrectionSchema } from "@/lib/trips/validation";
import { addSettlementCorrection } from "@/lib/trips/service";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/settlement-corrections -- an adjusting line or cash return on a settled trip, with a reason. */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], settlementCorrectionSchema, (input, user, ids) => addSettlementCorrection(ids.id, input, user.id));
}
