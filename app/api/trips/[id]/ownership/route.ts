import type { NextRequest } from "next/server";
import { z } from "zod";
import { tripMutation } from "@/lib/trips/route";
import { setTripOwnership } from "@/lib/trips/auto-plan";

const schema = z.object({
  hired: z.boolean(),
  hireAmount: z.string().trim().regex(/^\d{1,8}(\.\d{1,2})?$/, "Enter the hire cost, for example 200.").optional(),
  hiredFrom: z.string().trim().max(120).optional(),
});

/** POST /api/trips/[id]/ownership -- Milestone 69: hired truck or ours; the costs that follow from it are corrected. Trip-cash permission is checked in the service. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  return tripMutation(request, context.params, ["id"], schema, (input, user, ids) => setTripOwnership(ids.id, input, user.id));
}
