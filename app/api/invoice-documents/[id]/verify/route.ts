import { compareAfterInvoice, type PoCompareResult } from "@/lib/invoice-first/compare-by-po";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { verifyInvoiceDocument } from "@/lib/invoice-documents/service";

export const maxDuration = 60;

/** POST /api/invoice-documents/[id]/verify -- Milestone 50: save the checked invoice so it counts (one transaction). */
type RouteContext = { params: Promise<{ id: string }> };
const schema = z.object({ reading: z.unknown(), orderId: z.string().max(64).nullable(), acknowledgeMismatches: z.boolean(), note: z.string().max(1000).nullable() }).strict();

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid document id." }, { status: 400 });
  const body = await readJsonObject(request);
  if (!body.ok) return NextResponse.json({ success: false, message: body.message }, { status: 400 });
  const parsed = schema.safeParse(body.body);
  if (!parsed.success || (parsed.data.orderId !== null && !isValidId(parsed.data.orderId))) return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  try {
    const r = await verifyInvoiceDocument(id, parsed.data, { id: auth.user.id, role: auth.user.role });
    if (!r.ok) return NextResponse.json({ success: false, message: r.message }, { status: r.status });
    // M84: same PO number on the order and the invoice, so they are compared now. The invoice is already saved.
    let comparison: PoCompareResult | null = null;
    if (parsed.data.orderId) {
      try {
        comparison = await compareAfterInvoice(parsed.data.orderId, r.sapInvoiceId, { id: auth.user.id, role: auth.user.role });
      } catch (error) {
        console.error("[po-compare] failed after verifying", error instanceof Error ? error.message : "unknown error");
      }
    }
    return NextResponse.json({ success: true, sapInvoiceId: r.sapInvoiceId, matchedLines: r.matchedLines, replacedRecords: r.replacedRecords, comparison });
  } catch (error) {
    console.error("Invoice verification failed:", error);
    return NextResponse.json({ success: false, message: "Unable to save the invoice." }, { status: 500 });
  }
}
