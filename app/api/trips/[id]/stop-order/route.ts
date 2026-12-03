import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { tripStopOrderSchema } from "@/lib/costs/validation";
import { applyTripStopOrder } from "@/lib/maps/trip-route";

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], tripStopOrderSchema, (input, user, ids) => applyTripStopOrder(ids.id, input.stopIds, input.reason, user.id));
}
