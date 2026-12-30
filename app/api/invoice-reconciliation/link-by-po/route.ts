import { NextRequest, NextResponse } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { linkAndCompare } from "@/lib/invoice-reconciliation/po-link";

/** POST /api/invoice-reconciliation/link-by-po -- Milestone 82: links waiting invoices to the order with their PO number, then (M84) compares each order with its invoice. */
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  if (!(await mayVerifyInvoices(auth.user))) return NextResponse.json({ success: false, message: "Only managers, administrators or users allowed to verify invoices can link invoices." }, { status: 403 });
  try {
    return NextResponse.json({ success: true, ...(await linkAndCompare(auth.user.id)) });
  } catch (error) {
    console.error("[po-link] linking by PO number failed", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "The invoices could not be linked. Try again: what was already linked stays." }, { status: 500 });
  }
}
