import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { corridorSchema } from "@/lib/costs/validation";
import { saveCorridor } from "@/lib/costs/service";

export async function POST(request: NextRequest) {
  return managementMutation(request, null, [], corridorSchema, (input, user) => saveCorridor(null, input, user.id));
}
