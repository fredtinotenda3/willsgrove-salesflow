import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { depotSchema } from "@/lib/costs/validation";
import { saveDepot } from "@/lib/costs/service";

export async function POST(request: NextRequest) {
  return managementMutation(request, null, [], depotSchema, (input, user) => saveDepot(null, input, user.id));
}
