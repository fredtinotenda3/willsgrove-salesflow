import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { retireRateSchema } from "@/lib/trips/rates-core";
import { retireRate } from "@/lib/trips/rates";

/** Milestone 32 -- retire an approved rate. ADMINISTRATOR only (checked again in retireRate). */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], retireRateSchema, (input, user, ids) => retireRate(ids.id, input.reason, user));
}
