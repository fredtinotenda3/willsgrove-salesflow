import type { NextRequest } from "next/server";
import { z } from "zod";
import { tripMutation } from "@/lib/trips/route";
import { markTripDeliveredInFull } from "@/lib/trips/deliver-all";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/deliver-all -- record every open delivery on this trip as delivered in full. */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], z.object({}), (_input, user, ids) => markTripDeliveredInFull(ids.id, user.id));
}
