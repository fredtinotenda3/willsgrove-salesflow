import { NextRequest, NextResponse } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { runAgeingCheck } from "@/lib/invoice-ageing/service";

/** POST /api/invoice-ageing/run -- Milestone 52: "Check now" on the ageing page. Managers, administrators and invoice verifiers. */
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  if (!(await mayVerifyInvoices(auth.user))) {
    return NextResponse.json({ success: false, message: "Only managers, administrators or users allowed to verify invoices can run the check." }, { status: 403 });
  }
  try {
    const result = await runAgeingCheck("MANUAL");
    if (!result.ran) return NextResponse.json({ success: false, message: result.reason }, { status: 409 });
    return NextResponse.json({ success: true, result });
  } catch (error) {
    console.error("Invoice ageing check failed:", error);
    return NextResponse.json({ success: false, message: "The check failed. Try again." }, { status: 500 });
  }
}
