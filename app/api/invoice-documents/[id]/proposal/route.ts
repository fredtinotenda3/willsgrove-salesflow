import { NextRequest, NextResponse } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { invoiceReadingSchema } from "@/lib/invoice-documents/reading";
import { nativeRecordsOn, proposeMatch } from "@/lib/invoice-documents/service";

/**
 * POST /api/invoice-documents/[id]/proposal -- Milestone 50: the customer and order a reading points to (body: the
 * current, possibly edited reading; optional "orderId" to list SalesFlow records that would be replaced).
 * Read-only. POST only because the reading is a JSON body.
 */
type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid document id." }, { status: 400 });
  const body = await readJsonObject(request);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const reading = invoiceReadingSchema.safeParse((body.body as { reading?: unknown }).reading);
  if (!reading.success) return NextResponse.json({ success: false, message: "Invalid invoice data." }, { status: 400 });
  const orderRaw = (body.body as { orderId?: unknown }).orderId;
  try {
    const proposal = await proposeMatch(reading.data);
    const records = typeof orderRaw === "string" && isValidId(orderRaw) ? await nativeRecordsOn(orderRaw) : [];
    return NextResponse.json({ success: true, proposal, records }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Invoice proposal failed:", error);
    return NextResponse.json({ success: false, message: "Unable to look up the customer and orders." }, { status: 500 });
  }
}
