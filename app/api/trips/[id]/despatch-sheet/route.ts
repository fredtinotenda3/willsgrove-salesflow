import type { NextRequest } from "next/server";
import { tripMutation } from "@/lib/trips/route";
import { despatchSheetSchema } from "@/lib/trips/despatch-core";
import { saveDespatchSheet } from "@/lib/trips/despatch";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/despatch-sheet -- save the loader/checker, the diesel budget and the sheet's rows. */
export async function POST(request: NextRequest, context: Ctx) {
  return tripMutation(request, context.params, ["id"], despatchSheetSchema, (input, user, ids) => saveDespatchSheet(ids.id, input, user.id));
}
