import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { rateInputSchema } from "@/lib/trips/rates-core";
import { createRate } from "@/lib/trips/rates";

/** Milestone 32 -- propose a standard trip cash rate (always a draft). SALES_MANAGER/ADMINISTRATOR. */
export async function POST(request: NextRequest) {
  return managementMutation(request, null, [], rateInputSchema, (input, user) => createRate(input, user));
}
