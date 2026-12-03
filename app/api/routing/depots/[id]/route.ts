import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { depotSchema } from "@/lib/costs/validation";
import { saveDepot } from "@/lib/costs/service";

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], depotSchema, (input, user, ids) => saveDepot(ids.id, input, user.id));
}
