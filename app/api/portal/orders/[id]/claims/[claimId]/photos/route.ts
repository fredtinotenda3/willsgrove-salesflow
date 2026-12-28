import { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { isValidId } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { addClaimPhoto, MAX_CLAIM_PHOTO_BYTES } from "@/lib/portal/receiving";
import { fail, ok } from "@/lib/portal/http";

/** POST /api/portal/orders/[id]/claims/[claimId]/photos -- Milestone 68: one photo or PDF (field "file", optional "lineId") for the customer's own claim. */
export async function POST(request: NextRequest, context: { params: Promise<{ id: string; claimId: string }> }) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return fail({ status: 403, message: csrf.message });
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id, claimId } = await context.params;
  if (!isValidId(id) || !isValidId(claimId)) return fail({ status: 400, message: "Invalid claim." });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_CLAIM_PHOTO_BYTES + 64 * 1024) return fail({ status: 413, message: "The photo is too large." });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const lineId = form?.get("lineId");
  if (!(file instanceof File) || (lineId !== null && lineId !== undefined && (typeof lineId !== "string" || !isValidId(lineId)))) return fail({ status: 400, message: "Choose a photo to send." });
  if (file.size > MAX_CLAIM_PHOTO_BYTES) return fail({ status: 413, message: "The photo is too large." });
  try {
    const r = await addClaimPhoto(auth.principal, id, claimId, typeof lineId === "string" ? lineId : null, { bytes: Buffer.from(await file.arrayBuffer()), fileName: file.name, mimeType: file.type });
    return r.ok ? ok() : fail(r);
  } catch (error) {
    console.error("Portal claim photo failed:", error);
    return fail({ status: 500, message: "The photo could not be saved. Try again." });
  }
}
