/**
 * POST /api/orders/parse-po/learn
 *
 * Called by the New Order page right after an order that was pre-filled
 * from a PO/message is successfully created. Records what the operator
 * confirmed so the next PO from the same place fills itself in:
 *   - customerAliasKey ("<name> <Deliver To address>") -> the chosen customer
 *   - each line's original wording -> the product chosen for it (customer-specific)
 *
 * Uses the same alias tables and helpers as the review flow
 * (lib/matching/aliases.ts), so a later correction simply re-points the
 * alias. Only lines the operator kept are sent; nothing else is written.
 */
import type { NextRequest } from "next/server";
import { z } from "zod";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { requireUserOrResponse } from "@/lib/auth/current-user";
import { prisma } from "@/lib/prisma";
import { recordCustomerAlias, recordProductAlias } from "@/lib/matching/aliases";

const bodySchema = z.object({
  customerId: z.string().min(1).max(64),
  customerAliasKey: z.string().trim().min(3).max(500).nullable().optional(),
  products: z
    .array(z.object({ rawText: z.string().trim().min(2).max(500), productId: z.string().min(1).max(64) }))
    .max(300)
    .default([]),
});

export async function POST(request: NextRequest) {
  const csrf = verifyCsrfOrigin(request);
  if (!csrf.ok) return Response.json({ success: false, message: csrf.message }, { status: 403 });

  const auth = await requireUserOrResponse();
  if (!auth.ok) return auth.response;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ success: false, message: "Invalid request." }, { status: 400 });
  const { customerId, customerAliasKey, products } = parsed.data;

  try {
    const customer = await prisma.customer.findUnique({ where: { id: customerId }, select: { id: true, isDemo: true } });
    if (!customer) return Response.json({ success: false, message: "Customer not found." }, { status: 404 });

    const ids = [...new Set(products.map((p) => p.productId))];
    const existing = ids.length
      ? await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true } })
      : [];
    const valid = new Set(existing.map((p) => p.id));
    const seen = new Set<string>();
    const toRecord = products.filter((p) => {
      const key = `${p.rawText.toLowerCase()}|${p.productId}`;
      if (!valid.has(p.productId) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    await prisma.$transaction(async (tx) => {
      if (customerAliasKey) {
        await recordCustomerAlias(tx, { rawText: customerAliasKey, customerId, createdById: auth.user.id, isDemo: customer.isDemo });
      }
      for (const p of toRecord) {
        await recordProductAlias(tx, { rawText: p.rawText, productId: p.productId, customerId, createdById: auth.user.id, isDemo: customer.isDemo });
      }
    });

    return Response.json({ success: true, recorded: { customer: Boolean(customerAliasKey), products: toRecord.length } });
  } catch (error) {
    console.error("parse-po learn failed:", error);
    return Response.json({ success: false, message: "Could not save what was learned from this order." }, { status: 500 });
  }
}
