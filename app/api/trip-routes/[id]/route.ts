import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { routeInputSchema } from "@/lib/trips/rates-core";
import { saveRoute } from "@/lib/trips/rates";

/** Milestone 32 -- rename a route, change its match words, or switch it on or off. SALES_MANAGER/ADMINISTRATOR. */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], routeInputSchema, (input, user, ids) => saveRoute(ids.id, input, user));
}
