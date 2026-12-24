import { NextRequest, NextResponse } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId } from "@/lib/http";
import { MAX_INVOICE_DOCUMENT_BYTES, uploadInvoiceDocument } from "@/lib/invoice-documents/service";

/**
 * POST /api/invoice-documents -- Milestone 50: upload an SAP invoice (PDF, JPEG or PNG; multipart field "file",
 * optional "orderId" of the order being worked on). Stores it, reads it, and returns its id for the verify screen.
 * The same file uploaded again returns the existing document (duplicate: true). Any signed-in user may upload;
 * verifying is restricted (lib/invoice-documents/access.ts). Reading runs inside this request (no job queue).
 */
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_INVOICE_DOCUMENT_BYTES + 64 * 1024) return NextResponse.json({ success: false, message: "The file is larger than 15 MB." }, { status: 413 });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ success: false, message: "Expected a file upload." }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ success: false, message: "Choose a file to upload." }, { status: 400 });
  const orderRaw = form.get("orderId");
  const orderId = typeof orderRaw === "string" && isValidId(orderRaw) ? orderRaw : null;

  try {
    const result = await uploadInvoiceDocument({ buffer: Buffer.from(await file.arrayBuffer()), name: file.name }, { id: auth.user.id, role: auth.user.role }, orderId);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    return NextResponse.json({ success: true, id: result.id, duplicate: result.duplicate });
  } catch (error) {
    console.error("Invoice document upload failed:", error);
    return NextResponse.json({ success: false, message: "Unable to store the invoice." }, { status: 500 });
  }
}
