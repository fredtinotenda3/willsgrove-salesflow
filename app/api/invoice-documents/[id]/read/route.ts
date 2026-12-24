import { NextRequest, NextResponse } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { rereadInvoiceDocument } from "@/lib/invoice-documents/service";

/** POST /api/invoice-documents/[id]/read -- Milestone 50: read the document again (verifiers only; it costs an AI call). */
export const maxDuration = 120;
type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteContext) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  if (!(await mayVerifyInvoices(auth.user))) return NextResponse.json({ success: false, message: "Not allowed." }, { status: 403 });
  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid document id." }, { status: 400 });
  try {
    const r = await rereadInvoiceDocument(id);
    if (!r.ok) return NextResponse.json({ success: false, message: r.message }, { status: r.status });
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Invoice re-read failed:", error);
    return NextResponse.json({ success: false, message: "Unable to read the document." }, { status: 500 });
  }
}
