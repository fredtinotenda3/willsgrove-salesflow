import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { corridorSchema } from "@/lib/costs/validation";
import { saveCorridor } from "@/lib/costs/service";

export async function PATCH(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return managementMutation(request, context.params, ["id"], corridorSchema, (input, user, ids) => saveCorridor(ids.id, input, user.id));
}
