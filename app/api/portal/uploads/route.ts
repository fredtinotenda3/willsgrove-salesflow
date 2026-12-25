import { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { uploadPurchaseOrder } from "@/lib/portal/upload";
import { PORTAL_UPLOAD_MAX_BYTES } from "@/lib/portal/core";
import { fail, ok } from "@/lib/portal/http";

/**
 * POST /api/portal/uploads -- Milestone 55: the customer uploads their own PO (multipart, field "file"). It is read
 * through the staff PO intake and matcher into a new draft; lines the matcher is unsure of wait for the customer.
 */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  if (!(request.headers.get("content-type") ?? "").includes("multipart/form-data")) return fail({ status: 400, message: "Send the file as a form upload." });
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > PORTAL_UPLOAD_MAX_BYTES + 64 * 1024) return fail({ status: 413, message: "The file is larger than 15 MB." });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail({ status: 400, message: "The upload could not be read." });
  }
  const file = form.get("file");
  if (!(file instanceof File)) return fail({ status: 400, message: "Choose a file to upload." });
  if (file.size > PORTAL_UPLOAD_MAX_BYTES) return fail({ status: 413, message: "The file is larger than 15 MB." });
  try {
    const r = await uploadPurchaseOrder(auth.principal, { bytes: Buffer.from(await file.arrayBuffer()), fileName: file.name, mimeType: file.type });
    return r.ok ? ok({ draftId: r.draftId, added: r.added, needsChoice: r.needsChoice }) : fail(r);
  } catch (error) {
    console.error("Portal PO upload failed:", error);
    return fail({ status: 500, message: "The file could not be processed. Try again, or type the order." });
  }
}
