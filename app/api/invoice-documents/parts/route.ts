import { NextRequest, NextResponse } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { storeUploadPart } from "@/lib/invoice-documents/parts";
import { UPLOAD_PART_BYTES } from "@/lib/invoice-documents/upload-limits";

/** POST /api/invoice-documents/parts (M59) -- one piece of a large invoice file (raw bytes). Signed-in users only. */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return NextResponse.json({ success: false, message: csrf.message }, { status: 403 });
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  if (Number(request.headers.get("content-length") ?? "0") > UPLOAD_PART_BYTES) return NextResponse.json({ success: false, message: "That part is too large." }, { status: 413 });
  try {
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length === 0 || bytes.length > UPLOAD_PART_BYTES) return NextResponse.json({ success: false, message: "That part is empty or too large." }, { status: 400 });
    return NextResponse.json({ success: true, token: await storeUploadPart(auth.user.id, bytes) });
  } catch (error) {
    console.error("Invoice upload part failed:", error);
    return NextResponse.json({ success: false, message: "Unable to store the file." }, { status: 500 });
  }
}
