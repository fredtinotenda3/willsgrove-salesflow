import type { NextRequest } from "next/server";
import { z } from "zod";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { computeTripRoute } from "@/lib/maps/trip-route";

/** Milestone 17B -- compute and store the route of the trip's current stop order. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], z.object({}), (_input, user, ids) => computeTripRoute(ids.id, user.id));
}
