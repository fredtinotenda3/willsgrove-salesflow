import { requireUserOrResponse } from "@/lib/auth/current-user";
import { ordersToFix } from "@/lib/orders-to-fix";

/** GET /api/orders/to-fix -- Milestone 67: orders waiting for a correction, each with a link to the place to correct. */
export async function GET() {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  try {
    return Response.json({ success: true, ...(await ordersToFix()) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Orders to fix failed:", error);
    return Response.json({ success: false, message: "Unable to list the orders to fix." }, { status: 500 });
  }
}
