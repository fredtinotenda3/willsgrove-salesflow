import type { NextRequest } from "next/server";
import { managementMutation } from "@/lib/reporting/management-mutation";
import { geocodeSchema } from "@/lib/costs/validation";
import { geocodeAddress } from "@/lib/maps/provider";

/**
 * Milestone 17B -- address search through the configured provider (server
 * side, key never leaves the server). POST so it carries the CSRF check and
 * is never cached or prefetched. Returns suggestions only.
 */
export async function POST(request: NextRequest) {
  return managementMutation(request, null, [], geocodeSchema, async (input) => {
    const result = await geocodeAddress(input.text);
    return result.ok ? { ok: true as const, candidates: result.candidates } : { ok: false as const, status: 409, message: result.message };
  });
}
