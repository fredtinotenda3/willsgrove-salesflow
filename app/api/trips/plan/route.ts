import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { planTripSchema } from "@/lib/trips/plan-core";
import { planTrip } from "@/lib/trips/plan";

/**
 * POST /api/trips/plan -- Milestone 19A: crew, vehicle and cash set once, several invoiced orders
 * ticked, one confirm. Any signed-in user may plan a trip (the same as order-by-order dispatch);
 * recording cash on it needs trip-cash permission, checked in lib/trips/service.ts.
 */
export async function POST(request: NextRequest) {
  return tripMutation(request, Promise.resolve({}), [], planTripSchema, (input, user) => planTrip(input, user.id));
}
