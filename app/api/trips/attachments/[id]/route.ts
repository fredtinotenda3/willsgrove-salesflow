import { NextRequest, NextResponse } from "next/server";
import { isValidId } from "@/lib/http";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { getTripAttachmentForDownload } from "@/lib/trips/attachments";
import { getStorageDriver } from "@/lib/storage";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/trips/attachments/[id] -- download a trip receipt (any signed-in user, same as claim attachments). */
export async function GET(_request: NextRequest, context: Ctx) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid attachment id." }, { status: 400 });

  const attachment = await getTripAttachmentForDownload(id);
  if (!attachment) return NextResponse.json({ success: false, message: "Attachment not found." }, { status: 404 });
  const data = await getStorageDriver().get(attachment.storageKey);
  if (!data) {
    console.error(`TripAttachment ${id} has no bytes at its storage key.`);
    return NextResponse.json({ success: false, message: "The stored file could not be found." }, { status: 404 });
  }
  const asciiFallback = attachment.originalFileName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "_");
  return new NextResponse(new Uint8Array(data), {
    status: 200,
    headers: {
      "Content-Type": attachment.mimeType,
      "Content-Length": String(attachment.fileSize),
      "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(attachment.originalFileName)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
