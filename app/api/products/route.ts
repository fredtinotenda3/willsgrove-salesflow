import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { prisma } from "@/lib/prisma";
import { NextRequest } from "next/server";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import {
  listProducts,
  parseProductListQuery,
} from "@/lib/product-queries";

export async function GET(request: NextRequest) {
  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  try {
    const parsed = parseProductListQuery(request.nextUrl.searchParams);

    if (!parsed.ok) {
      return Response.json(
        { success: false, message: parsed.message },
        { status: 400 }
      );
    }

    const result = await listProducts(parsed.query);

    return Response.json(
      { success: true, ...result },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("Product list failed:", error);

    return Response.json(
      { success: false, message: "Unable to load products." },
      { status: 500 }
    );
  }
}
/**
 * POST /api/products -- add ONE catalogue item that exists in SAP but has
 * not been imported yet, from the New Order page's "Add product" card.
 * The SAP item code is mandatory and unique: this never invents a product
 * outside SAP (the SAP handover needs a real code). Restricted to the roles
 * that already manage master data, and audited.
 */
const createProductSchema = z.object({
  sapItemCode: z.string().trim().min(1, "SAP item code is required.").max(40).regex(/^[A-Za-z0-9\-_.]+$/, "SAP item code may only contain letters, digits, - _ ."),
  itemName: z.string().trim().min(2, "Item name is required.").max(200),
  unitOfMeasure: z.string().trim().toUpperCase().max(20).regex(/^[A-Z0-9/]*$/, "Unit must be a short code like KG, EA, PNT.").optional().transform((v) => (v ? v : null)),
  packSize: z.string().trim().max(40).optional().transform((v) => (v ? v : null)),
  category: z.string().trim().max(80).optional().transform((v) => (v ? v : null)),
});

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });

  const auth = await requireUserOrResponse(["SALES_MANAGER", "ADMINISTRATOR"]);
  if (!auth.ok) return auth.response;

  const parsed = createProductSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[String(issue.path[0] ?? "form")] ??= issue.message;
    return Response.json({ success: false, message: "Validation failed.", fieldErrors }, { status: 400 });
  }
  const input = parsed.data;

  try {
    const clash = await prisma.product.findUnique({ where: { sapItemCode: input.sapItemCode }, select: { id: true, itemName: true } });
    if (clash) {
      return Response.json(
        { success: false, message: `SAP code ${input.sapItemCode} already exists (${clash.itemName}). Search for it instead.`, fieldErrors: { sapItemCode: "Already exists." } },
        { status: 409 }
      );
    }
    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: { sapItemCode: input.sapItemCode, itemName: input.itemName, unitOfMeasure: input.unitOfMeasure, packSize: input.packSize, category: input.category },
        select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true },
      });
      await tx.auditEvent.create({
        data: { actorId: auth.user.id, action: "PRODUCT_CREATED_FROM_ORDER", entityType: "Product", entityId: created.id, afterData: { ...input } },
      });
      return created;
    });
    return Response.json({ success: true, product }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Product create failed:", error);
    return Response.json({ success: false, message: "Unable to create the product." }, { status: 500 });
  }
}
