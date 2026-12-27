import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { costUnitMatches } from "@/lib/costs/line-cost-math";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { hasPricePermission } from "@/lib/pricing/access";
import { setPriceInTx } from "@/lib/pricing/customer-prices";
import { setListPrice } from "@/lib/pricing/price-admin";
import { normalizePrice, pricesEqual, validateUnitPrice } from "@/lib/pricing/price-core";
import { unitForProduct } from "@/lib/po-parse/units";

/**
 * Milestone 66 -- prices the customer writes in the portal.
 *
 * A written price that is not already our price for that customer is kept on the line (customerWrittenPrice) and marked
 * TO_CONFIRM. The order cannot be accepted until staff confirm each one, agree another, or use ours. The agreed price
 * is saved, by default for this customer, so their next order fetches it.
 */
export const PRICE_SAVES = ["CUSTOMER", "EVERYONE", "ORDER"] as const;
export type PriceSave = (typeof PRICE_SAVES)[number];

/** Marks a new order's lines, in the order's own transaction. Returns how many need confirming. */
export async function markCustomerPrices(tx: PrismaTransactionClient, customerId: string, lines: { lineId: string; productId: string; written: Prisma.Decimal | null }[]): Promise<number> {
  const written = lines.filter((l) => l.written !== null);
  if (written.length === 0) return 0;
  const ours = (await resolveCustomerPriceListPrices(tx, customerId, written.map((l) => l.productId))).priceByProductId;
  let count = 0;
  for (const l of written) {
    if (pricesEqual(l.written!.toString(), ours.get(l.productId) ?? null)) continue;
    await tx.orderLine.update({ where: { id: l.lineId }, data: { customerWrittenPrice: l.written, priceCheck: "TO_CONFIRM" } });
    count++;
  }
  return count;
}

export type PriceCheckLine = {
  lineId: string;
  lineNumber: number;
  product: string;
  wording: string;
  unit: string;
  /** The unit our prices for this product are per. */
  productUnit: string | null;
  quantity: string;
  written: string;
  ours: string | null;
  /** False when the line's unit is not the product's: the price then belongs to this order only. */
  canSave: boolean;
};

export async function linesToConfirm(orderId: string): Promise<PriceCheckLine[]> {
  const o = await prisma.customerOrder.findUnique({
    where: { id: orderId },
    select: { customerId: true, currency: true, lines: { where: { priceCheck: "TO_CONFIRM" }, orderBy: { lineNumber: "asc" }, select: { id: true, lineNumber: true, originalProductDescription: true, requestedQuantity: true, requestedUnitCode: true, customerWrittenPrice: true, product: { select: { id: true, itemName: true, unitOfMeasure: true, category: true } } } } },
  });
  if (!o || o.lines.length === 0) return [];
  const r = await resolveCustomerPriceListPrices(prisma, o.customerId, o.lines.flatMap((l) => (l.product ? [l.product.id] : [])));
  return o.lines.map((l) => {
    const productUnit = l.product ? unitForProduct(l.product) : null;
    return {
      lineId: l.id,
      lineNumber: l.lineNumber,
      product: l.product?.itemName ?? l.originalProductDescription,
      wording: l.originalProductDescription,
      unit: l.requestedUnitCode,
      productUnit,
      quantity: l.requestedQuantity.toString(),
      written: normalizePrice(l.customerWrittenPrice!.toString()),
      ours: r.currencyCode === o.currency && l.product ? (r.priceByProductId.get(l.product.id) ?? null) : null,
      canSave: l.product !== null && productUnit !== null && costUnitMatches(productUnit, l.requestedUnitCode),
    };
  });
}

type Result = { ok: true } | { ok: false; status: number; message: string };

export async function confirmCustomerPrice(orderId: string, lineId: string, input: { price: string; save: PriceSave }, actor: { id: string }): Promise<Result> {
  const v = validateUnitPrice(input.price);
  if (!v.ok || Number(v.value) <= 0) return { ok: false, status: 400, message: "Enter a price above zero (up to 4 decimals)." };
  const price = normalizePrice(v.value);
  const [check, order, user] = await Promise.all([
    linesToConfirm(orderId).then((ls) => ls.find((l) => l.lineId === lineId)),
    prisma.customerOrder.findUnique({ where: { id: orderId }, select: { reference: true, customerId: true, currency: true, status: true, customer: { select: { priceListId: true } } } }),
    prisma.user.findUnique({ where: { id: actor.id }, select: { role: true, canManagePrices: true } }),
  ]);
  if (!order || !check) return { ok: false, status: 409, message: "This price is already settled. Reload the page." };
  if (order.status === "CANCELLED" || order.status === "REJECTED") return { ok: false, status: 409, message: "This order is closed." };
  if (input.save !== "ORDER" && !check.canSave) return { ok: false, status: 400, message: `The customer ordered in ${check.unit}, but our price is per ${check.productUnit ?? "another unit"}. Keep this price for this order only.` };
  const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: lineId }, select: { productId: true } });

  if (input.save === "EVERYONE" && !pricesEqual(price, check.ours)) {
    if (!user || !hasPricePermission(user)) return { ok: false, status: 403, message: "Only people who manage prices can change the price for everyone. Save it for this customer instead." };
    if (!order.customer.priceListId) return { ok: false, status: 409, message: "This customer has no price list. Save the price for this customer instead." };
    // The list first: if it is refused (a linked price, a later price already entered), nothing on the order changes.
    const saved = await setListPrice(order.customer.priceListId, line.productId!, price, actor.id);
    if (!saved.ok) return { ok: false, status: 409, message: saved.message };
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
    const agreed = pricesEqual(price, check.written) ? "CONFIRMED" : "CHANGED";
    // customerUnitPrice is the line's working price, as when staff edit it; what the customer wrote stays in customerWrittenPrice.
    const done = await tx.orderLine.updateMany({ where: { id: lineId, orderId, priceCheck: "TO_CONFIRM" }, data: { customerUnitPrice: price, approvedUnitPrice: null, priceCheck: agreed, priceCheckedAt: new Date() } });
    if (done.count === 0) return { ok: false as const, status: 409, message: "This price is already settled. Reload the page." };
    if (input.save === "CUSTOMER" && !pricesEqual(price, check.ours)) {
      const saved = await setPriceInTx(tx, { customerId: order.customerId, productId: line.productId!, unitPrice: price, currencyCode: order.currency, reason: `Agreed on portal order ${order.reference}` }, actor.id, "UI");
      if (!saved.ok) throw new PriceRefused(saved.message);
    }
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "CUSTOMER_WRITTEN_PRICE_SETTLED", entityType: "OrderLine", entityId: lineId, beforeData: { written: check.written, ours: check.ours }, afterData: { orderId, orderReference: order.reference, price, result: agreed, savedFor: input.save } } });
    return { ok: true as const };
  }, TRANSACTION_OPTIONS).catch((e: unknown) => {
    if (e instanceof PriceRefused) return { ok: false as const, status: 409, message: e.message };
    throw e;
  });
}

class PriceRefused extends Error {}
