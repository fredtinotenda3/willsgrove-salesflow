import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { tripCorridorSchema } from "@/lib/costs/validation";
import { setTripCorridor } from "@/lib/maps/trip-route";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], tripCorridorSchema, (input, user, ids) => setTripCorridor(ids.id, input.corridorId, input.depotId, user.id));
}
