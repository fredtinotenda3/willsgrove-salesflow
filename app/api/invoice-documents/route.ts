import { NextRequest, NextResponse } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { isValidId, readJsonObject } from "@/lib/http";
import { MAX_INVOICE_DOCUMENT_BYTES, uploadInvoiceDocument } from "@/lib/invoice-documents/service";
import { assembleUploadParts } from "@/lib/invoice-documents/parts";

/**
 * POST /api/invoice-documents -- Milestone 50: upload an SAP invoice (PDF, JPEG or PNG; multipart field "file",
 * optional "orderId" of the order being worked on). Stores it, reads it, and returns its id for the verify screen.
 * A PDF holding several SAP invoices is split into one document per invoice (M59); "ids" lists them all.
 * The same file uploaded again returns the existing document (duplicate: true). Any signed-in user may upload;
 * verifying is restricted (lib/invoice-documents/access.ts). Reading runs inside this request (no job queue).
 */
export const maxDuration = 120;

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const read = await readUpload(request, auth.user.id);
  if (!read.ok) return NextResponse.json({ success: false, message: read.message }, { status: read.status });
  const orderId = read.orderId && isValidId(read.orderId) ? read.orderId : null;

  try {
    const result = await uploadInvoiceDocument(read.file, { id: auth.user.id, role: auth.user.role }, orderId);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    return NextResponse.json({ success: true, id: result.id, duplicate: result.duplicate, ids: result.ids, duplicates: result.duplicates });
  } catch (error) {
    console.error("Invoice document upload failed:", error);
    return NextResponse.json({ success: false, message: "Unable to store the invoice." }, { status: 500 });
  }
}

type Upload = { ok: true; file: { buffer: Buffer; name: string }; orderId: string | null } | { ok: false; status: number; message: string };

/** A multipart file, or (large files, M59) JSON naming the parts already sent. */
async function readUpload(request: NextRequest, userId: string): Promise<Upload> {
  const tooLarge = { ok: false as const, status: 413, message: "The file is larger than 15 MB." };
  if (request.headers.get("content-type")?.startsWith("application/json")) {
    const body = await readJsonObject(request);
    if (!body.ok) return { ok: false, status: 400, message: body.message };
    const { parts, name, orderId } = body.body;
    if (!Array.isArray(parts) || !parts.every((p): p is string => typeof p === "string") || typeof name !== "string") return { ok: false, status: 400, message: "Expected the uploaded parts and the file name." };
    const buffer = await assembleUploadParts(userId, parts, MAX_INVOICE_DOCUMENT_BYTES);
    if (!buffer) return { ok: false, status: 400, message: "The upload was incomplete. Choose the file and upload it again." };
    return { ok: true, file: { buffer, name }, orderId: typeof orderId === "string" ? orderId : null };
  }
  if (Number(request.headers.get("content-length") ?? "0") > MAX_INVOICE_DOCUMENT_BYTES + 64 * 1024) return tooLarge;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { ok: false, status: 400, message: "Expected a file upload." };
  }
  const file = form.get("file");
  if (!(file instanceof File)) return { ok: false, status: 400, message: "Choose a file to upload." };
  const orderId = form.get("orderId");
  return { ok: true, file: { buffer: Buffer.from(await file.arrayBuffer()), name: file.name }, orderId: typeof orderId === "string" ? orderId : null };
}
