import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { standardRunningCostSchema } from "@/lib/costs/validation";
import { applyStandardRunningCost } from "@/lib/maps/trip-route";

/** Milestone 17B -- add a STANDARD running-cost line (km x the vehicle's rate). */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], standardRunningCostSchema, (input, user, ids) => applyStandardRunningCost(ids.id, input.distanceBasis, user.id));
}
