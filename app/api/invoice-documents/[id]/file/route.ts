import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isValidId } from "@/lib/http";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { getStorageDriver } from "@/lib/storage";

/**
 * GET /api/invoice-documents/[id]/file -- Milestone 50: the original uploaded invoice, streamed to signed-in staff
 * only (no public URL exists). Served inline with the type recorded at upload, never the client's claim.
 */
type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return NextResponse.json({ success: false, message: "Invalid document id." }, { status: 400 });
  const doc = await prisma.invoiceDocument.findUnique({ where: { id }, select: { storageKey: true, mimeType: true, originalFileName: true } });
  if (!doc) return NextResponse.json({ success: false, message: "Document not found." }, { status: 404 });
  const data = await getStorageDriver().get(doc.storageKey);
  if (!data) {
    console.error("Invoice document bytes missing for", id);
    return NextResponse.json({ success: false, message: "The stored file is missing." }, { status: 500 });
  }
  const safeName = doc.originalFileName.replace(/[^\w.\- ]/g, "_");
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": doc.mimeType,
      "Content-Length": String(data.length),
      "Content-Disposition": `inline; filename="${safeName}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
