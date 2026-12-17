import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { approveRateSchema } from "@/lib/trips/rates-core";
import { approveRate } from "@/lib/trips/rates";

/** Milestone 32 -- approve a draft rate. ADMINISTRATOR only (checked again in approveRate). */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], approveRateSchema, (_input, user, ids) => approveRate(ids.id, user));
}
