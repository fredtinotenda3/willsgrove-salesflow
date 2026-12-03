import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { vehicleCostRateSchema } from "@/lib/costs/validation";
import { addVehicleCostRate } from "@/lib/costs/service";

/** Milestone 17B -- add a dated fuel standard / running cost per km for a vehicle. SALES_MANAGER/ADMINISTRATOR. */
export async function POST(request: NextRequest) {
  return managementMutation(request, null, [], vehicleCostRateSchema, (input, user) => addVehicleCostRate(input, user.id));
}
