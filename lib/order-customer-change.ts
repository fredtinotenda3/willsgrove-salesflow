import "server-only";
import { poTaken, poTakenMessage } from "@/lib/invoice-documents/po-search";
import { Prisma, type OrderStatus } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { getOrderEditPolicyTx } from "@/lib/order-editing";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import { recordCustomerAlias } from "@/lib/matching/aliases";
import { buildCustomerSearchText } from "@/lib/matching/customer-matcher";
import { normalizeMatchText } from "@/lib/matching/normalize";
import { extractionHeaderSchema } from "@/lib/extraction/schema";
import {
  addressFromLocation,
  checkCurrency,
  diffLinePrices,
  finalLinePrices,
  mayChangeCustomer,
  previewWarnings,
  sapLocksCustomer,
  validateReason,
  type LinePriceDiff,
} from "@/lib/order-customer-change-core";

/**
 * Milestone 48 (redesign Stage 4) -- "Change customer" on an order: a preview, then one transaction.
 * The rules and the decisions behind them are in lib/order-customer-change-core.ts.
 *
 * The transaction locks the order row, re-checks everything the preview showed (role, edit policy, SAP state,
 * currency, location ownership) and refuses a save made from an out-of-date screen (expectedUpdatedAt). It then
 * moves the order to the new customer, sets the delivery location and address, re-prices lines only when asked,
 * re-points the PO-intake alias, writes one ORDER_CUSTOMER_CHANGED audit event with every before/after value and
 * the reason, and adds a timeline note naming both SAP codes. Saving the same customer again changes nothing.
 */

type Tx = PrismaTransactionClient;
type Actor = { id: string; role: string };

export type CustomerCard = {
  id: string;
  name: string;
  sapCustomerCode: string | null;
  branchCode: string | null;
  storeCode: string | null;
  currencyCode: string | null;
  priceListName: string | null;
  paymentTermsCode: string | null;
  creditHold: boolean;
};

export type CustomerChangePreview = {
  orderId: string;
  reference: string;
  orderCurrency: string;
  /** Pass back unchanged when saving: a save from an out-of-date screen is refused. */
  expectedUpdatedAt: string;
  from: CustomerCard;
  to: CustomerCard;
  currentAddress: string | null;
  currentLocationLabel: string | null;
  locations: { id: string; label: string; address: string; isDefault: boolean }[];
  lines: LinePriceDiff[];
  aliasText: string | null;
  warnings: string[];
  /** Why the change cannot be made, when it cannot. */
  blocked: string | null;
};

export type ChangeResult =
  | { ok: true; changed: boolean; repricedLines: number; aliasTaught: boolean }
  | { ok: false; status: number; message: string };

const customerCardSelect = {
  id: true,
  name: true,
  sapCustomerCode: true,
  branchCode: true,
  storeCode: true,
  currencyCode: true,
  paymentTermsCode: true,
  creditHold: true,
  status: true,
  isDemo: true,
  priceList: { select: { name: true } },
} satisfies Prisma.CustomerSelect;

type CustomerRow = Prisma.CustomerGetPayload<{ select: typeof customerCardSelect }>;

function card(c: CustomerRow): CustomerCard {
  return {
    id: c.id,
    name: c.name,
    sapCustomerCode: c.sapCustomerCode,
    branchCode: c.branchCode,
    storeCode: c.storeCode,
    currencyCode: c.currencyCode,
    priceListName: c.priceList?.name ?? null,
    paymentTermsCode: c.paymentTermsCode,
    creditHold: c.creditHold,
  };
}

async function loadOrder(db: Tx | typeof prisma, orderId: string) {
  return db.customerOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      reference: true,
      status: true,
      currency: true,
      isDemo: true,
      updatedAt: true,
      createdById: true,
      customerId: true,
      deliveryAddress: true,
      handedToSapAt: true,
      sentToInvoicingAt: true,
      customer: { select: customerCardSelect },
      customerLocation: { select: { id: true, label: true } },
      integrationOperation: { select: { status: true } },
      sourceQuotation: { select: { quotationNumber: true } },
      approvalRequests: { where: { status: "PENDING" }, select: { id: true } },
      lines: { orderBy: { lineNumber: "asc" }, select: { id: true, lineNumber: true, originalProductDescription: true, productId: true, customerUnitPrice: true } },
      documents: {
        select: { extractionRuns: { where: { extractedHeader: { not: Prisma.DbNull } }, orderBy: { createdAt: "desc" }, take: 1, select: { extractedHeader: true, createdAt: true } } },
      },
    },
  });
}
type LoadedOrder = NonNullable<Awaited<ReturnType<typeof loadOrder>>>;

/** The PO header text this order was read from (newest extraction across its documents), or null for a typed order. */
function poHeaderText(order: LoadedOrder): string | null {
  const runs = order.documents.flatMap((d) => d.extractionRuns).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  for (const run of runs) {
    const parsed = extractionHeaderSchema.safeParse(run.extractedHeader);
    if (!parsed.success) continue;
    const text = buildCustomerSearchText(parsed.data.customerNameRaw, parsed.data.storeOrBranchRaw);
    if (text) return text;
  }
  return null;
}

/** Everything that refuses the change, in the order a person would want to hear it. Null when allowed. */
async function blockReason(db: Tx | typeof prisma, order: LoadedOrder, target: CustomerRow | null, actor: Actor): Promise<string | null> {
  const sent = order.sentToInvoicingAt !== null;
  if (!mayChangeCustomer(actor.role, actor.id, order.createdById, sent)) return sent ? "This order was sent to invoicing: only a sales manager or an administrator can change its customer now." : "Only a sales manager, an administrator or the salesperson who captured this order can change its customer.";
  const policy = await getOrderEditPolicyTx(db as Tx, order.id);
  if (!policy || !policy.canChangeCustomer) return policy?.lockedReason && !policy.canEditHeader ? policy.lockedReason : sent ? "An invoice is already linked to this order. Take the invoice off it first (on the invoice's page), then change the customer." : "The customer can only be changed before picking starts.";
  if (sapLocksCustomer({ handedToSapAt: order.handedToSapAt?.toISOString() ?? null, integrationStatus: order.integrationOperation?.status ?? null })) {
    return "This order has been sent to SAP (or a submission is in progress), so its customer cannot change here. Cancel it in SAP and here, then enter it again.";
  }
  if (!target || target.status !== "ACTIVE") return "Choose an active customer.";
  if (target.isDemo !== order.isDemo) return order.isDemo ? "A demo order can only move to a demo customer." : "A real order cannot move to a demo customer.";
  return null;
}

export async function previewCustomerChange(orderId: string, targetCustomerId: string, actor: Actor): Promise<{ ok: true; preview: CustomerChangePreview } | { ok: false; status: number; message: string }> {
  const order = await loadOrder(prisma, orderId);
  if (!order) return { ok: false, status: 404, message: "Order not found." };
  const target = await prisma.customer.findUnique({ where: { id: targetCustomerId }, select: customerCardSelect });
  if (!target) return { ok: false, status: 404, message: "Customer not found." };

  const productIds = order.lines.map((l) => l.productId).filter((id): id is string => Boolean(id));
  const resolved = await resolveCustomerPriceListPrices(prisma, target.id, productIds, new Date());
  const currency = checkCurrency(order.currency, resolved.currencyCode);
  const lines = diffLinePrices(
    order.lines.map((l) => ({ id: l.id, lineNumber: l.lineNumber, description: l.originalProductDescription, productId: l.productId, currentPrice: l.customerUnitPrice?.toString() ?? null })),
    resolved.priceByProductId,
  );
  const locations = await prisma.customerLocation.findMany({
    where: { customerId: target.id, isActive: true },
    orderBy: [{ isDefault: "desc" }, { label: "asc" }],
    select: { id: true, label: true, addressLine1: true, addressLine2: true, city: true, province: true, isDefault: true },
  });
  const aliasText = poHeaderText(order);
  const blocked =
    target.id === order.customerId ? "This order already belongs to that customer." : (await blockReason(prisma, order, target, actor)) ?? (currency.ok ? null : currency.message);

  return {
    ok: true,
    preview: {
      orderId: order.id,
      reference: order.reference,
      orderCurrency: order.currency,
      expectedUpdatedAt: order.updatedAt.toISOString(),
      from: card(order.customer),
      to: card(target),
      currentAddress: order.deliveryAddress,
      currentLocationLabel: order.customerLocation?.label ?? null,
      locations: locations.map((l) => ({ id: l.id, label: l.label, address: addressFromLocation(l), isDefault: l.isDefault })),
      lines,
      aliasText,
      warnings: previewWarnings({
        currencyNote: currency.ok ? currency.note : null,
        creditHold: target.creditHold,
        termsChange: target.paymentTermsCode !== order.customer.paymentTermsCode ? { from: order.customer.paymentTermsCode, to: target.paymentTermsCode } : null,
        linkedQuotation: order.sourceQuotation?.quotationNumber ?? null,
        pendingApprovals: order.approvalRequests.length,
        aliasText,
        sentToInvoicing: order.sentToInvoicingAt !== null,
        linesWithoutNewPrice: lines.filter((l) => l.kind === "no-new-price" || l.kind === "no-product").length,
        targetHasLocations: locations.length > 0,
      }),
      blocked,
    },
  };
}

export type ApplyCustomerChangeInput = {
  customerId: string;
  customerLocationId: string | null;
  /** Required when no location is chosen; ignored when one is (the location's address is used). */
  deliveryAddress: string | null;
  reprice: boolean;
  reason: string;
  expectedUpdatedAt: string;
};

export async function applyCustomerChange(orderId: string, input: ApplyCustomerChangeInput, actor: Actor): Promise<ChangeResult> {
  const reason = validateReason(input.reason);
  if (!reason.ok) return { ok: false, status: 400, message: reason.message };

  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CustomerOrder" WHERE id = ${orderId} FOR UPDATE`;
    const order = await loadOrder(tx, orderId);
    if (!order) return { ok: false as const, status: 404, message: "Order not found." };

    // Idempotent: the same target again is a no-op, even from an older screen (a double submit lands here).
    if (order.customerId === input.customerId) return { ok: true as const, changed: false, repricedLines: 0, aliasTaught: false };
    if (order.updatedAt.toISOString() !== input.expectedUpdatedAt) {
      return { ok: false as const, status: 409, message: "This order changed since you opened the preview. Close it and try again." };
    }

    const target = await tx.customer.findUnique({ where: { id: input.customerId }, select: customerCardSelect });
    const blocked = await blockReason(tx, order, target, actor);
    if (blocked) return { ok: false as const, status: target ? 409 : 400, message: blocked };
    const to = target!;

    const productIds = order.lines.map((l) => l.productId).filter((id): id is string => Boolean(id));
    const resolved = await resolveCustomerPriceListPrices(tx, to.id, productIds, new Date());
    const currency = checkCurrency(order.currency, resolved.currencyCode);
    if (!currency.ok) return { ok: false as const, status: 409, message: currency.message };

    // M82: the target customer's order may already have this PO (the same order entered twice).
    const po = await tx.customerOrder.findUniqueOrThrow({ where: { id: orderId }, select: { customerPoReference: true } });
    const taken = await poTaken(tx, to.id, po.customerPoReference, orderId);
    if (taken) return { ok: false as const, status: 409, message: poTakenMessage(taken) };

    let location: { id: string; label: string; address: string } | null = null;
    if (input.customerLocationId) {
      const l = await tx.customerLocation.findUnique({ where: { id: input.customerLocationId }, select: { id: true, customerId: true, isActive: true, label: true, addressLine1: true, addressLine2: true, city: true, province: true } });
      if (!l || l.customerId !== to.id || !l.isActive) return { ok: false as const, status: 400, message: "Choose one of the new customer's active delivery locations." };
      location = { id: l.id, label: l.label, address: addressFromLocation(l) };
    }
    const typedAddress = input.deliveryAddress?.trim() || null;
    if (!location && !typedAddress) return { ok: false as const, status: 400, message: "Choose a delivery location or type the delivery address for the new customer." };
    const newAddress = location ? location.address : typedAddress!.slice(0, 500);

    const diffs = diffLinePrices(
      order.lines.map((l) => ({ id: l.id, lineNumber: l.lineNumber, description: l.originalProductDescription, productId: l.productId, currentPrice: l.customerUnitPrice?.toString() ?? null })),
      resolved.priceByProductId,
    );
    const priceChanges = finalLinePrices(diffs, input.reprice);
    for (const p of priceChanges) await tx.orderLine.update({ where: { id: p.id }, data: { customerUnitPrice: p.to === null ? null : new Prisma.Decimal(p.to) } });

    await tx.customerOrder.update({
      where: { id: orderId },
      data: { customer: { connect: { id: to.id } }, customerLocation: location ? { connect: { id: location.id } } : { disconnect: true }, deliveryAddress: newAddress },
    });

    const aliasText = poHeaderText(order);
    let previousAliasCustomerId: string | null = null;
    if (aliasText) {
      previousAliasCustomerId = (await tx.customerAlias.findUnique({ where: { normalizedText: normalizeMatchText(aliasText) }, select: { customerId: true } }))?.customerId ?? null;
      await recordCustomerAlias(tx, { rawText: aliasText, customerId: to.id, createdById: actor.id, isDemo: order.isDemo });
    }

    const from = order.customer;
    const code = (c: { name: string; sapCustomerCode: string | null }) => `${c.name} (${c.sapCustomerCode ?? "no SAP code"})`;
    const priceNote = input.reprice ? `${priceChanges.length} line price${priceChanges.length === 1 ? "" : "s"} re-priced` : "prices kept";
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        changedById: actor.id,
        fromStatus: order.status as OrderStatus,
        toStatus: order.status as OrderStatus,
        notes: `Customer changed: ${code(from)} -> ${code(to)}; delivery to ${location ? location.label : "a typed address"}; ${priceNote}. Reason: ${reason.reason}`.slice(0, 1000),
      },
    });
    await tx.auditEvent.create({
      data: {
        actorId: actor.id,
        action: "ORDER_CUSTOMER_CHANGED",
        entityType: "CustomerOrder",
        entityId: orderId,
        beforeData: {
          customerId: from.id,
          customerName: from.name,
          sapCustomerCode: from.sapCustomerCode,
          customerLocationId: order.customerLocation?.id ?? null,
          customerLocationLabel: order.customerLocation?.label ?? null,
          deliveryAddress: order.deliveryAddress,
          linePrices: priceChanges.map((p) => ({ lineId: p.id, price: p.from })),
          aliasText,
          aliasCustomerId: previousAliasCustomerId,
        },
        afterData: {
          customerId: to.id,
          customerName: to.name,
          sapCustomerCode: to.sapCustomerCode,
          customerLocationId: location?.id ?? null,
          customerLocationLabel: location?.label ?? null,
          deliveryAddress: newAddress,
          reprice: input.reprice,
          linePrices: priceChanges.map((p) => ({ lineId: p.id, price: p.to })),
          aliasText,
          aliasCustomerId: aliasText ? to.id : null,
          reason: reason.reason,
        },
      },
    });
    return { ok: true as const, changed: true, repricedLines: priceChanges.length, aliasTaught: Boolean(aliasText) };
  }, TRANSACTION_OPTIONS);
}
