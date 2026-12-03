import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { pinSchema } from "@/lib/costs/validation";
import { setLocationPin } from "@/lib/costs/service";

/** Milestone 17B -- set (ACTUAL_PIN / GEOCODED) or clear a customer location's pin. SALES_MANAGER/ADMINISTRATOR. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], pinSchema, (input, user, ids) => setLocationPin(ids.id, input, user.id));
}
