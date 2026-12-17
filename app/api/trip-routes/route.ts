import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { routeInputSchema } from "@/lib/trips/rates-core";
import { saveRoute } from "@/lib/trips/rates";

/** Milestone 32 -- add a delivery route for standard trip cash. SALES_MANAGER/ADMINISTRATOR. */
export async function POST(request: NextRequest) {
  return managementMutation(request, null, [], routeInputSchema, (input, user) => saveRoute(null, input, user));
}
