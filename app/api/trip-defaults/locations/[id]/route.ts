import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { locationDefaultSchema } from "@/lib/trips/defaults-core";
import { saveLocationDefault } from "@/lib/trips/defaults";

/** Milestone 19 -- set or change a delivery place's distance and usual tolls. SALES_MANAGER/ADMINISTRATOR. */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], locationDefaultSchema, (input, user, ids) => saveLocationDefault(ids.id, input, user.id));
}
