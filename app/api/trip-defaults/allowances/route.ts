import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { allowanceDefaultsSchema } from "@/lib/trips/defaults-core";
import { saveAllowanceDefaults } from "@/lib/trips/defaults";

/** Milestone 19 -- default driver and assistant allowance per trip. SALES_MANAGER/ADMINISTRATOR. */
export async function PATCH(request: NextRequest) {
  return managementMutation(request, null, [], allowanceDefaultsSchema, (input, user) => saveAllowanceDefaults(input, user.id));
}
