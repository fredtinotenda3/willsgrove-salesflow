import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getSettingValues } from "@/lib/admin/settings-store";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import { resolveLines } from "@/lib/po-parse/resolve";
import { parsePackSize } from "@/lib/po-parse/units";
import { unitsAgree } from "@/lib/portal/core";
import { harareToday, sellUnit } from "@/lib/portal/ordering";
import { createQuotation } from "@/lib/quotations/create";
import { issueQuotation } from "@/lib/quotations/issue";
import type { AskedItem } from "./understand-core";

/**
 * Milestone 70 -- a quotation prepared from a message, as an ordinary DRAFT quotation.
 *
 * A line goes on it only when the product was matched with confidence (the matcher orders use, this customer's own
 * wording first), the quantity and unit are clear, and the customer has an approved price for it today. Every other
 * line is listed for a person, on the draft's internal notes: no price is ever made up, and none is left at zero.
 */
export type PreparedQuotation = { quotationId: string | null; number: string | null; issued: boolean; quoted: { name: string; quantity: string; unit: string }[]; toCheck: { text: string; why: string }[] };

export async function prepareQuotation(args: { customerId: string; customerContactId?: string | null; pricesVisible: boolean; items: readonly AskedItem[]; actorId: string; portal: boolean }): Promise<PreparedQuotation> {
  const settings = await getSettingValues();
  const resolved = await resolveLines(args.items.map((i, n) => ({ lineNumber: n + 1, rawText: i.raw, description: i.description, quantity: i.quantity, unit: i.unit, packSize: parsePackSize(i.description)?.label ?? null, measureOnly: false, unitPrice: null, customerItemCode: null, confidence: 1, warnings: [] })), args.customerId);
  const ids = [...new Set(resolved.flatMap((r) => (r.matched ? [r.matched.id] : [])))];
  const [products, prices] = await Promise.all([
    prisma.product.findMany({ where: { id: { in: ids }, status: "ACTIVE", isDemo: false }, select: { id: true, itemName: true, unitOfMeasure: true, category: true } }),
    resolveCustomerPriceListPrices(prisma, args.customerId, ids),
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  const lines: { productId: string; name: string; quantity: string; unit: string; price: string }[] = [];
  const toCheck: PreparedQuotation["toCheck"] = [];
  for (const [n, r] of resolved.entries()) {
    const asked = args.items[n]!;
    const product = r.matched ? productById.get(r.matched.id) : undefined;
    const price = product ? prices.priceByProductId.get(product.id) : undefined;
    const unit = product ? sellUnit(product) : "";
    const why = !product ? "the product is not clear" : asked.quantity === null ? "no quantity was given" : !unitsAgree(asked.unit, unit) ? `asked in ${asked.unit}, sold in ${unit || "another unit"}` : price === undefined ? "there is no approved price" : null;
    if (why || !product || price === undefined || asked.quantity === null) toCheck.push({ text: asked.raw, why: why ?? "it needs checking" });
    else lines.push({ productId: product.id, name: product.itemName, quantity: asked.quantity, unit, price });
  }
  const none = { quotationId: null, number: null, issued: false, quoted: [], toCheck };
  if (lines.length === 0 || !prices.currencyCode) return none;

  const customer = await prisma.customer.findUnique({ where: { id: args.customerId }, select: { accountManager: { select: { id: true, status: true } } } });
  const salesperson = customer?.accountManager?.status === "ACTIVE" ? customer.accountManager.id : (await prisma.user.findFirst({ where: { status: "ACTIVE", role: "SALES_MANAGER" }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
  const today = harareToday();
  const validUntil = new Date(new Date(`${today}T00:00:00Z`).getTime() + (settings["assistant.quotationValidDays"] ?? 7) * 86_400_000).toISOString().slice(0, 10);
  const created = await createQuotation(
    {
      customerId: args.customerId,
      customerContactId: args.customerContactId ?? undefined,
      quotationDate: today,
      validUntil,
      currency: prices.currencyCode,
      salespersonId: salesperson,
      internalNotes: [`Prepared by the assistant from a customer message, at the customer's approved prices.`, ...toCheck.map((t) => `Not on it: "${t.text}" (${t.why}).`)].join("\n").slice(0, 4000),
      lines: lines.map((l) => ({ isUnlistedItem: false as const, productId: l.productId, quantity: l.quantity, unitOfMeasure: l.unit || undefined, unitPrice: l.price })),
    },
    args.actorId,
  );
  if (!created.ok) {
    console.error(`The assistant could not create a quotation: ${created.message}`);
    return none;
  }
  let issued = false;
  if (args.portal && args.pricesVisible && settings["assistant.autoIssueQuotations"] === 1 && toCheck.length === 0 && prices.currencyCode === "USD") {
    const q = await prisma.quotation.findUniqueOrThrow({ where: { id: created.id }, select: { total: true } });
    // issueQuotation() still applies the approval policies.
    if (q.total.lessThanOrEqualTo(new Prisma.Decimal(settings["assistant.autoQuoteLimitUsd"] ?? 0))) issued = (await issueQuotation(created.id, args.actorId)).ok;
  }
  return { quotationId: created.id, number: created.quotationNumber, issued, quoted: lines.map(({ name, quantity, unit }) => ({ name, quantity, unit })), toCheck };
}
