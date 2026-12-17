import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { approveRateSchema } from "@/lib/trips/rates-core";
import { deleteDraftRate } from "@/lib/trips/rates";

/** Milestone 32 -- delete a draft rate. SALES_MANAGER/ADMINISTRATOR. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], approveRateSchema, (_input, user, ids) => deleteDraftRate(ids.id, user));
}
