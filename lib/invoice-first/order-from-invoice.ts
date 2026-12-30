import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { createOrderCore, generateOrderReference, TRANSACTION_OPTIONS } from "@/lib/orders";
import { mayVerifyInvoices } from "@/lib/invoice-documents/access";
import { findOrderByPo, poNotice, poTaken, poTakenMessage } from "@/lib/invoice-documents/po-search";
import { samePo } from "@/lib/invoice-documents/reference";
import { moveInvoiceToOrder } from "@/lib/invoice-reconciliation/manual-actions";
import { recomputeInvoiceHeaderStatus } from "@/lib/invoice-reconciliation/match-invoice";
import { addressFromLocation } from "@/lib/order-customer-change-core";
import { pricePaid, soldUnit } from "@/lib/sap-catalogue/core";
import { confirmComparisonIn } from "./compare";
import { COMPARABLE_STATUSES } from "./core";

/**
 * Milestone 85 -- goods sent with no order (an allocation, a phone call nobody typed): one click makes the order from
 * the verified SAP invoice, already compared, so it can go on a trip. Never automatic: the copy always equals its
 * invoice, so it would hide what was not supplied and orders nobody entered. It is marked SAP_INVOICE, left out of
 * demand and supply reports (lib/order-demand.ts), and gives way when the customer's own order arrives.
 */
type Actor = { id: string; role: string };
type Fail = { ok: false; status: number; message: string };
const no = (status: number, message: string): Fail => ({ ok: false, status, message });
const MIN_REASON = 10;

export type FromInvoiceOffer =
  /** blocked: it may not be done, and why. */
  | { state: "BLOCKED"; why: string }
  /** needsReason: an order probably exists; the person says why it is not used. waiting: open orders with no invoice. */
  | { state: "OFFER"; needsReason: boolean; notice: string | null; waiting: { id: string; label: string }[] };

const INVOICE = {
  id: true, sapDocNum: true, source: true, isDemo: true, isCancelledOrReversed: true, matchedCustomerId: true, assignedOrderId: true, sapOrderReference: true, currencyCode: true, invoiceDate: true,
  deliveryRecord: { select: { id: true } },
  _count: { select: { claims: true, creditNotes: true } },
  lines: { orderBy: { lineNumber: "asc" as const }, select: { id: true, lineNumber: true, sapItemCode: true, sapItemDescription: true, quantityInvoiced: true, unitOfMeasure: true, unitPrice: true, discount: true, taxAmount: true, grossAmount: true, matchedOrderId: true } },
} satisfies Prisma.SapInvoiceSelect;
type Invoice = Prisma.SapInvoiceGetPayload<{ select: typeof INVOICE }>;

async function offerFor(db: PrismaTransactionClient | typeof prisma, inv: Invoice): Promise<FromInvoiceOffer> {
  const blocked = (why: string): FromInvoiceOffer => ({ state: "BLOCKED", why });
  if (inv.isCancelledOrReversed) return blocked("This invoice is cancelled.");
  if (inv.source === "SALESFLOW_RECORD") return blocked("This was typed in SalesFlow for its order.");
  if (!inv.matchedCustomerId) return blocked("Its customer code is not in SalesFlow. Add the customer first.");
  if (inv.assignedOrderId || inv.lines.some((l) => l.matchedOrderId)) return blocked("This invoice is already on an order.");
  if (inv.deliveryRecord || inv._count.claims > 0 || inv._count.creditNotes > 0) return blocked("A delivery outcome, claim or credit note is recorded against this invoice.");
  if (inv.lines.length === 0) return blocked("This invoice has no lines.");
  if (inv.lines.some((l) => !l.quantityInvoiced.greaterThan(0))) return blocked("A line on this invoice has no quantity.");
  const found = await findOrderByPo(db, inv.matchedCustomerId, inv.sapOrderReference);
  if (found.kind === "one") return blocked(`Its PO ${found.po} is on ${found.order.reference}. Use "Link and compare" on Invoice reconciliation.`);
  if (found.kind !== "none" && found.kind !== "no-number") return blocked(poNotice(found)!);
  const waiting = await db.customerOrder.findMany({
    where: { customerId: inv.matchedCustomerId, isDemo: inv.isDemo, source: { not: "SAP_INVOICE" }, comparedAt: null, status: { in: [...COMPARABLE_STATUSES, "AWAITING_ACCEPTANCE"] }, assignedSapInvoices: { none: { isCancelledOrReversed: false } } },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { id: true, reference: true, customerPoReference: true },
  });
  return { state: "OFFER", needsReason: found.kind === "none" || waiting.length > 0, notice: poNotice(found), waiting: waiting.map((o) => ({ id: o.id, label: `${o.reference} (customer PO: ${o.customerPoReference ?? "none"})` })) };
}

export async function offerOrderFromInvoice(sapInvoiceId: string): Promise<FromInvoiceOffer | null> {
  const inv = await prisma.sapInvoice.findUnique({ where: { id: sapInvoiceId }, select: INVOICE });
  return inv ? offerFor(prisma, inv) : null;
}

export async function createOrderFromInvoice(sapInvoiceId: string, reasonRaw: string | null, actor: Actor): Promise<{ ok: true; orderId: string; reference: string } | Fail> {
  if (!(await mayVerifyInvoices(actor))) return no(403, "Only managers, administrators or users allowed to verify invoices can create an order from an invoice.");
  const reason = reasonRaw?.trim() || null;
  return prisma.$transaction(async (tx) => {
    // One order per invoice, however many times or by how many people the button is pressed.
    await tx.$queryRaw`SELECT "id" FROM "SapInvoice" WHERE "id" = ${sapInvoiceId} FOR UPDATE`;
    const inv = await tx.sapInvoice.findUnique({ where: { id: sapInvoiceId }, select: INVOICE });
    if (!inv) return no(404, "Invoice not found.");
    const taken = inv.matchedCustomerId ? await poTaken(tx, inv.matchedCustomerId, inv.sapOrderReference) : null;
    if (taken) return no(409, poTakenMessage(taken));
    const offer = await offerFor(tx, inv);
    if (offer.state === "BLOCKED") return no(409, offer.why);
    if (offer.needsReason && (!reason || reason.length < MIN_REASON)) return no(400, `Say why the customer's own order is not entered (at least ${MIN_REASON} characters).`);

    const [customer, products] = await Promise.all([
      tx.customer.findUniqueOrThrow({ where: { id: inv.matchedCustomerId! }, select: { id: true, accountManagerId: true, accountManager: { select: { status: true } }, locations: { where: { isActive: true, isDefault: true }, take: 1, select: { id: true, label: true, addressLine1: true, addressLine2: true, city: true, province: true } } } }),
      tx.product.findMany({ where: { sapItemCode: { in: inv.lines.flatMap((l) => (l.sapItemCode ? [l.sapItemCode] : [])) }, isDemo: inv.isDemo }, select: { id: true, sapItemCode: true, unitOfMeasure: true } }),
    ]);
    const byCode = new Map(products.map((p) => [p.sapItemCode, p]));
    const location = customer.locations[0] ?? null;
    const day = inv.invoiceDate ? inv.invoiceDate.toISOString().slice(0, 10) : null;
    const reference = generateOrderReference();
    const note = `Created from SAP invoice ${inv.sapDocNum}: no order was entered.${reason ? ` ${reason}` : ""}`;
    const order = await createOrderCore(
      tx,
      reference,
      {
        customerId: customer.id,
        customerLocationId: location?.id ?? null,
        customerPoReference: inv.sapOrderReference?.trim().slice(0, 100) || null,
        source: "SAP_INVOICE",
        orderDate: day,
        // The address printed on the invoice is the customer's office, so only the saved delivery location is used.
        requestedDeliveryDate: null,
        deliveryAddress: location ? addressFromLocation(location) : null,
        currency: inv.currencyCode ?? undefined,
        salespersonId: customer.accountManagerId && customer.accountManager?.status === "ACTIVE" ? customer.accountManagerId : null,
        internalNotes: note.slice(0, 2000),
        lines: inv.lines.map((l) => {
          const product = l.sapItemCode ? byCode.get(l.sapItemCode) : undefined;
          return {
            originalProductDescription: l.sapItemDescription ?? l.sapItemCode ?? "Item without a description",
            productId: product?.id,
            sapItemCodeSnapshot: l.sapItemCode ?? undefined,
            requestedQuantity: l.quantityInvoiced.toString(),
            requestedUnitCode: soldUnit(l.sapItemDescription ?? "", l.unitOfMeasure) ?? product?.unitOfMeasure?.trim().toUpperCase() ?? "EA",
            customerUnitPrice: pricePaid({ unitPrice: l.unitPrice?.toString() ?? null, vat: l.taxAmount?.toString() ?? null, discount: l.discount?.toString() ?? null, gross: l.grossAmount?.toString() ?? null, quantity: l.quantityInvoiced.toString() }) ?? undefined,
          };
        }),
      } as Parameters<typeof createOrderCore>[2],
      actor.id,
      inv.isDemo,
      { statusNote: note.slice(0, 1000) },
    );

    // Line by line, not by item code: an invoice may hold the same item twice.
    const now = new Date();
    await tx.sapInvoice.update({ where: { id: inv.id }, data: { assignedOrderId: order.id } });
    for (const [n, l] of inv.lines.entries()) {
      const orderLineId = order.lines.find((x) => x.lineNumber === n + 1)!.id;
      await tx.sapInvoiceLine.update({ where: { id: l.id }, data: { matchStatus: "AUTO_MATCHED", matchMethod: "AUTOMATIC", matchedOrderId: order.id, matchedOrderLineId: orderLineId, matchNote: "The order was created from this invoice.", matchedById: actor.id, matchedAt: now } });
    }
    await recomputeInvoiceHeaderStatus(tx, inv.id);
    const done = await confirmComparisonIn(tx, order.id, actor);
    if (!done.ok) throw new Error(`Order from invoice ${inv.sapDocNum}: ${done.message}`);
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "ORDER_CREATED_FROM_SAP_INVOICE", entityType: "CustomerOrder", entityId: order.id, afterData: { reference, sapInvoiceId: inv.id, sapDocNum: inv.sapDocNum, reason, waitingOrders: offer.waiting.map((o) => o.label) } } });
    return { ok: true as const, orderId: order.id, reference };
  }, TRANSACTION_OPTIONS);
}

/** Takes a copied order away: its invoice is free again and the copy is cancelled, never deleted. Refused once goods left. */
async function removeCopy(tx: PrismaTransactionClient, orderId: string, why: string, actorId: string): Promise<{ ok: true; reference: string } | Fail> {
  await tx.$queryRaw`SELECT "id" FROM "CustomerOrder" WHERE "id" = ${orderId} FOR UPDATE`;
  const o = await tx.customerOrder.findUnique({ where: { id: orderId }, select: { reference: true, source: true, status: true, comparedAt: true, comparedById: true, assignedSapInvoices: { select: { id: true } }, _count: { select: { dispatchRecords: { where: { status: { not: "CANCELLED" } } }, unfulfilledDemands: true } } } });
  if (!o) return no(404, "Order not found.");
  if (o.source !== "SAP_INVOICE") return no(409, "Only an order created from an invoice can be removed here.");
  if (o.status === "CANCELLED") return no(409, "This order was already removed.");
  if (o._count.dispatchRecords > 0) return no(409, `${o.reference} is on a trip or delivered. Take it off the trip first.`);
  if (o._count.unfulfilledDemands > 0) return no(409, `${o.reference} has lost sales recorded on it. Compare it again first.`);
  await tx.customerOrder.update({ where: { id: orderId }, data: { comparedAt: null, comparedById: null } });
  for (const i of o.assignedSapInvoices) {
    const r = await moveInvoiceToOrder(tx, i.id, null, why, actorId);
    if (!r.ok) throw new RemoveRefused(r.message);
  }
  await tx.customerOrder.update({ where: { id: orderId }, data: { status: "CANCELLED" } });
  await tx.orderStatusHistory.create({ data: { orderId, changedById: actorId, fromStatus: o.status, toStatus: "CANCELLED", notes: why.slice(0, 1000) } });
  await tx.auditEvent.create({ data: { actorId, action: "ORDER_FROM_INVOICE_REMOVED", entityType: "CustomerOrder", entityId: orderId, beforeData: { status: o.status, comparedAt: o.comparedAt?.toISOString() ?? null, comparedById: o.comparedById }, afterData: { status: "CANCELLED", reason: why } } });
  return { ok: true, reference: o.reference };
}
/** Thrown so that everything already changed in the transaction is undone. */
class RemoveRefused extends Error {}

export async function removeOrderFromInvoice(orderId: string, actor: Actor): Promise<{ ok: true; reference: string } | Fail> {
  if (!(await mayVerifyInvoices(actor))) return no(403, "Only managers, administrators or users allowed to verify invoices can do this.");
  try {
    return await prisma.$transaction((tx) => removeCopy(tx, orderId, "The order created from the invoice was undone.", actor.id), TRANSACTION_OPTIONS);
  } catch (error) {
    if (error instanceof RemoveRefused) return no(409, error.message);
    throw error;
  }
}

/** The customer's own order is here: copies made from invoices with the same PO give way to it. */
export async function replaceCopiesOf(orderId: string, actorId: string): Promise<string[]> {
  const real = await prisma.customerOrder.findUnique({ where: { id: orderId }, select: { reference: true, customerId: true, customerPoReference: true, source: true, status: true, isDemo: true } });
  if (!real || real.isDemo || real.source === "SAP_INVOICE" || !(COMPARABLE_STATUSES as readonly string[]).includes(real.status)) return [];
  const copies = await prisma.customerOrder.findMany({ where: { customerId: real.customerId, source: "SAP_INVOICE", status: { not: "CANCELLED" }, isDemo: false, customerPoReference: { not: null } }, select: { id: true, customerPoReference: true } });
  const out: string[] = [];
  // The very same PO only: "107687 ADDITION" is a follow-up to the copy, not the order it stands in for.
  for (const c of copies.filter((x) => samePo(x.customerPoReference, real.customerPoReference))) {
    try {
      const r = await prisma.$transaction((tx) => removeCopy(tx, c.id, `Replaced by the customer's own order ${real.reference}, which has the same PO number.`, actorId), TRANSACTION_OPTIONS);
      if (r.ok) out.push(r.reference);
    } catch (error) {
      if (!(error instanceof RemoveRefused)) throw error;
    }
  }
  return out;
}
