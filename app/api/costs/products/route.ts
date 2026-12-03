import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { productCostSchema } from "@/lib/costs/validation";
import { addProductCost } from "@/lib/costs/service";

/** Milestone 17B -- add a dated product cost (append-only). SALES_MANAGER/ADMINISTRATOR. */
export async function POST(request: NextRequest) {
  return managementMutation(request, null, [], productCostSchema, (input, user) => addProductCost(input, user.id));
}
