import { NextRequest, NextResponse } from "next/server";
import { isValidId } from "@/lib/http";
import { requirePortalOrResponse } from "@/lib/portal/guard";
import { portalDocumentFor } from "@/lib/portal/upload";
import { fail } from "@/lib/portal/http";

/** GET /api/portal/documents/[id] -- Milestone 55: download the customer's own uploaded PO file. Never another login's. */
type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const auth = await requirePortalOrResponse();
  if (!auth.ok) return auth.response;
  const { id } = await context.params;
  if (!isValidId(id)) return fail({ status: 400, message: "Invalid file." });
  const doc = await portalDocumentFor(auth.principal, id);
  if (!doc) return fail({ status: 404, message: "Not found." });
  const ascii = doc.fileName.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  return new NextResponse(new Uint8Array(doc.bytes), {
    headers: {
      "Content-Type": doc.mimeType,
      "Content-Length": String(doc.bytes.length),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
