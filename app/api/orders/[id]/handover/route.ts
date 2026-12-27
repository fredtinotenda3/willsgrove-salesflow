import { NextRequest } from "next/server";
import { isValidId } from "@/lib/http";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { listOrderHandovers } from "@/lib/handover/queries";

type RouteContext = { params: Promise<{ id: string }> };

/** GET: the invoicing files saved for this order (append-only). A file is made only by "Send to invoicing" (M67). */
export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isValidId(id)) {
    return Response.json({ success: false, message: "Invalid order id." }, { status: 400 });
  }

  try {
    const handovers = await listOrderHandovers(id);
    return Response.json({ success: true, handovers }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Handover list failed:", error);
    return Response.json({ success: false, message: "Unable to load this order's handovers." }, { status: 500 });
  }
}
