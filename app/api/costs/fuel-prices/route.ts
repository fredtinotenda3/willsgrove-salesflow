import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { fuelPriceSchema } from "@/lib/costs/validation";
import { addFuelPrice } from "@/lib/costs/service";

/** Milestone 17B -- add a dated pump price per litre. SALES_MANAGER/ADMINISTRATOR. */
export async function POST(request: NextRequest) {
  return managementMutation(request, null, [], fuelPriceSchema, (input, user) => addFuelPrice(input, user.id));
}
