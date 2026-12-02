import { NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { listOpenTrips } from "@/lib/trips/queries";
import { loadTripCashActor } from "@/lib/trips/service";
import { hasTripCashPermission } from "@/lib/trips/rules";

/** GET /api/trips/open -- open (planned) trips for the dispatch form, and whether this user may record cash. */
export async function GET() {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  try {
    const [trips, actor] = await Promise.all([listOpenTrips(), loadTripCashActor(auth.user.id)]);
    return NextResponse.json({ success: true, trips, canRecordCash: actor ? hasTripCashPermission(actor) : false }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Listing open trips failed:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "Unable to load open trips." }, { status: 500 });
  }
}
