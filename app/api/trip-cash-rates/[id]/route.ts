import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { rateInputSchema } from "@/lib/trips/rates-core";
import { updateRate } from "@/lib/trips/rates";

/** Milestone 32 -- edit a draft rate. SALES_MANAGER/ADMINISTRATOR. Approved rates are never edited. */
export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], rateInputSchema, (input, user, ids) => updateRate(ids.id, input, user));
}
