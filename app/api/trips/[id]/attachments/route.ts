import { NextRequest, NextResponse } from "next/server";
import { isValidId } from "@/lib/http";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { MAX_TRIP_ATTACHMENT_BYTES, uploadTripAttachment } from "@/lib/trips/attachments";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/trips/[id]/attachments -- multipart "file" (+ optional "settlementLineId"). Trip-cash permission. */
export async function POST(request: NextRequest, context: Ctx) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid trip id." }, { status: 400 });

  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > MAX_TRIP_ATTACHMENT_BYTES + 64 * 1024) {
    return NextResponse.json({ success: false, message: "File exceeds the 20 MB upload limit." }, { status: 413 });
  }
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ success: false, message: "Expected multipart/form-data with a 'file' field." }, { status: 400 });
  }
  const file = formData.get("file");
  if (!(file instanceof File)) return NextResponse.json({ success: false, message: "Missing 'file' field." }, { status: 400 });
  const lineRaw = formData.get("settlementLineId");
  const settlementLineId = typeof lineRaw === "string" && lineRaw.length > 0 ? lineRaw : null;
  if (settlementLineId && !isValidId(settlementLineId)) return NextResponse.json({ success: false, message: "Invalid settlementLineId." }, { status: 400 });

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await uploadTripAttachment(id, settlementLineId, buffer, file.name || "receipt", file.type || "application/octet-stream", auth.user.id);
    if (!result.ok) return NextResponse.json({ success: false, message: result.message }, { status: result.status });
    return NextResponse.json({ success: true, id: result.id, downloadUrl: `/api/trips/attachments/${result.id}` }, { status: 201 });
  } catch (error) {
    console.error("Trip attachment upload failed:", error instanceof Error ? error.message : "unknown error");
    return NextResponse.json({ success: false, message: "Unable to save this attachment." }, { status: 500 });
  }
}
