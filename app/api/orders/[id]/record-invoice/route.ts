import { NextRequest, NextResponse } from "next/server";
import { isValidId } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { getInvoiceRecordingEligibility, listRecordedInvoicesForOrder } from "@/lib/invoice-recording/queries";
import { INVOICE_RESET_ROLES } from "@/lib/invoice-recording/validation";

/**
 * Real-world fix (native invoice recording) -- see lib/invoice-recording/
 * validation.ts's own comment for the full design.
 *
 * GET  /api/orders/[id]/record-invoice -- what's left to invoice on this
 * order right now (dispatched lines not yet fully invoiced), for the
 * order detail page's "Record Invoice" panel to render.
 * POST /api/orders/[id]/record-invoice -- record the invoice. Any
 * authenticated user, same role-agnostic precedent this project already
 * follows for recording a delivery outcome (lib/invoice-delivery/
 * record-outcome.ts's own comment) and for filing an invoice claim.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!isValidId(id)) {
    return NextResponse.json({ success: false, message: "Invalid order id." }, { status: 400 });
  }

  try {
    const [eligibility, recordedInvoices] = await Promise.all([
      getInvoiceRecordingEligibility(id),
      listRecordedInvoicesForOrder(id),
    ]);
    if (!eligibility) {
      return NextResponse.json({ success: false, message: "Order not found." }, { status: 404 });
    }
    // canReset is a UI hint only; POST .../reset enforces the same role
    // list server-side.
    const canReset = (INVOICE_RESET_ROLES as readonly string[]).includes(auth.user.role);
    return NextResponse.json({ success: true, eligibility, recordedInvoices, canReset }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Invoice-recording eligibility lookup failed:", error);
    return NextResponse.json({ success: false, message: "Unable to load invoicing status for this order." }, { status: 500 });
  }
}

/**
 * Milestone 50: invoicing is done in SAP, so an invoice is no longer typed into SalesFlow. The SAP invoice is
 * uploaded and verified instead (/invoice-reconciliation/uploads). Invoices recorded here before M50 stay as they
 * are (source SALESFLOW_RECORD), can still be reset, and are replaced when the real SAP invoice is verified.
 */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) {
    return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  }
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  return NextResponse.json(
    { success: false, message: "Invoices are made in SAP. Upload the SAP invoice (Money > Invoice reconciliation > Upload SAP invoice) instead of typing it here." },
    { status: 410 },
  );
}
