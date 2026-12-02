import { NextResponse } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { getOrderStageCounts } from "@/lib/order-queries";

/** GET /api/orders/summary -- Orders-page summary card counts (any signed-in user, like GET /api/orders). */
export async function GET() {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  try {
    const counts = await getOrderStageCounts();
    return NextResponse.json({ success: true, counts }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Order summary failed:", error);
    return NextResponse.json({ success: false, message: "Unable to load order counts." }, { status: 500 });
  }
}
