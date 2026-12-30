/**
 * Correcting an order after it was created: edit / delete / add lines and
 * fix header details (PO reference, dates, delivery address,
 * notes; the customer moves only through lib/order-customer-change.ts), so a mistake can be fixed and the Warehouse Assembly Form
 * reprinted.
 *
 * What may change depends on how far the order has gone. One policy,
 * computed here, is used by the API (enforcement) and the page (which
 * buttons to show):
 *
 *   Before picking (RECEIVED .. APPROVED)        everything: lines, customer, header
 *   Picking in progress (session IN_PROGRESS)    lines not yet picked: everything;
 *                                                lines already picked: price + notes only
 *                                                (the picked quantity is a warehouse fact);
 *                                                add lines; header except customer
 *   Picked, not yet invoiced                     price + notes on every line; header except customer
 *   Dispatched / invoiced / completed /          read-only -- the order is now evidence for
 *   cancelled / rejected                          deliveries, invoices and claims; corrections
 *                                                go through those workflows
 *
 * Every change is one transaction under a row lock on the order, writes an
 * audit event with before/after values and a line on the order's timeline.
 * Line numbers are never reused or renumbered (a deleted line leaves a gap),
 * so printed forms and the audit trail keep pointing at the same line.
 */
import { poTaken, poTakenMessage } from "@/lib/invoice-documents/po-search";
import { samePo } from "@/lib/invoice-documents/reference";
import "server-only";
import { Prisma, type OrderStatus } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import { costForLine, resolveProductCosts } from "@/lib/order-cost-resolution";
import { recordProductAlias } from "@/lib/matching/aliases";
import { contradicts } from "@/lib/matching/order-match";
import { orderCatalogue } from "@/lib/matching/order-matcher";
import { normalizeMatchText } from "@/lib/matching/normalize";

export type LineEditMode = "full" | "priceAndNotes" | "none";

export type OrderEditPolicy = {
  /** Whether any correction is possible at all. */
  editable: boolean;
  /** Why not (shown to the user) when something is locked. */
  lockedReason: string | null;
  canEditHeader: boolean;
  canChangeCustomer: boolean;
  canAddLines: boolean;
  /** Default mode for lines; a picked line during picking is narrowed to priceAndNotes. */
  lineMode: LineEditMode;
  /** Lines that have a recorded pick (only price/notes may change on them). */
  pickedLineIds: string[];
};

export type OrderEditFacts = {
  status: OrderStatus | string;
  completed: boolean;
  liveDispatchCount: number;
  invoiced: boolean;
  pickingSessionStatus: "IN_PROGRESS" | "COMPLETED" | "AUTHORIZED" | null;
  pickedLineIds: string[];
  /** M57: sent to invoicing (invoice-first). Omitted = false. */
  sentToInvoicing?: boolean;
  /** M79: an invoice is linked to the order in any way, or it was compared with one. Omitted = false. */
  invoiceTouched?: boolean;
};

const PRE_PICKING = new Set(["AWAITING_ACCEPTANCE", "RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED", "DRAFT"]);

/** Pure: the policy for a given state. Unit-tested. */
export function computeOrderEditPolicy(f: OrderEditFacts): OrderEditPolicy {
  const locked = (reason: string): OrderEditPolicy => ({
    editable: false,
    lockedReason: reason,
    canEditHeader: false,
    canChangeCustomer: false,
    canAddLines: false,
    lineMode: "none",
    pickedLineIds: f.pickedLineIds,
  });
  if (f.status === "CANCELLED" || f.status === "REJECTED") return locked("This order is cancelled/rejected.");
  if (f.completed) return locked("This order is completed.");
  if (f.invoiced) return locked("An invoice is recorded against this order; correct it through the invoice / claim workflow.");
  if (f.liveDispatchCount > 0) return locked("This order has been dispatched; correct quantities through Record Delivery or a claim.");

  if (PRE_PICKING.has(String(f.status))) {
    return { editable: true, lockedReason: null, canEditHeader: true, canChangeCustomer: true, canAddLines: true, lineMode: "full", pickedLineIds: f.pickedLineIds };
  }
  // M57: sent to invoicing, no invoice recorded yet -- the order can still be corrected in full. The forms must then be
  // printed again. M79: the customer too (by a manager), until an invoice is linked: an order taken under a duplicate
  // customer record could otherwise never meet its invoice.
  if (f.sentToInvoicing && f.status === "READY_TO_INVOICE") {
    return {
      editable: true,
      lockedReason: "Sent to invoicing: after a correction, use Reprint forms so the warehouse and the invoicing team work from the corrected order.",
      canEditHeader: true,
      canChangeCustomer: !f.invoiceTouched,
      canAddLines: true,
      lineMode: "full",
      pickedLineIds: [],
    };
  }
  if (f.status === "PICKING" && f.pickingSessionStatus === "IN_PROGRESS") {
    return {
      editable: true,
      lockedReason: f.pickedLineIds.length > 0 ? "Lines already picked can only have their price or notes corrected." : null,
      canEditHeader: true,
      canChangeCustomer: false,
      canAddLines: true,
      lineMode: "full",
      pickedLineIds: f.pickedLineIds,
    };
  }
  // Picking completed/authorized, not yet dispatched or invoiced.
  return {
    editable: true,
    lockedReason: "Picking is finished: only prices and notes can be corrected now.",
    canEditHeader: true,
    canChangeCustomer: false,
    canAddLines: false,
    lineMode: "priceAndNotes",
    pickedLineIds: f.pickedLineIds,
  };
}

export function lineModeFor(policy: OrderEditPolicy, lineId: string): LineEditMode {
  if (policy.lineMode === "full" && policy.pickedLineIds.includes(lineId)) return "priceAndNotes";
  return policy.lineMode;
}

type Tx = PrismaTransactionClient;

async function loadFacts(db: Tx | typeof prisma, orderId: string): Promise<(OrderEditFacts & { id: string; reference: string; isDemo: boolean; customerId: string }) | null> {
  const order = await db.customerOrder.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      reference: true,
      status: true,
      isDemo: true,
      customerId: true,
      sentToInvoicingAt: true,
      comparedAt: true,
      dispatchRecords: { select: { status: true } },
      pickingSessions: { select: { status: true, createdAt: true, lines: { select: { orderLineId: true, foundQuantity: true, pickedAt: true } } }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });
  if (!order) return null;
  const invoiced = (await db.sapInvoice.count({ where: { matchedOrderId: orderId, isCancelledOrReversed: false } })) > 0;
  const linked = await db.sapInvoice.count({ where: { isCancelledOrReversed: false, OR: [{ assignedOrderId: orderId }, { lines: { some: { OR: [{ matchedOrderId: orderId }, { matchedOrderLine: { orderId } }] } } }] } });
  const session = order.pickingSessions[0] ?? null;
  return {
    id: order.id,
    reference: order.reference,
    isDemo: order.isDemo,
    customerId: order.customerId,
    status: order.status,
    // "Completed" means every recorded invoice has its delivery outcome, so it implies invoiced (locked below).
    completed: false,
    liveDispatchCount: order.dispatchRecords.filter((d) => d.status !== "CANCELLED").length,
    invoiced,
    pickingSessionStatus: (session?.status as OrderEditFacts["pickingSessionStatus"]) ?? null,
    sentToInvoicing: order.sentToInvoicingAt !== null,
    invoiceTouched: linked > 0 || order.comparedAt !== null,
    pickedLineIds: session ? session.lines.filter((l) => l.foundQuantity !== null || l.pickedAt !== null).map((l) => l.orderLineId) : [],
  };
}

/** Same policy, read inside a caller's transaction (after it has locked the order). */
export async function getOrderEditPolicyTx(tx: Tx, orderId: string): Promise<OrderEditPolicy | null> {
  const facts = await loadFacts(tx, orderId);
  return facts ? computeOrderEditPolicy(facts) : null;
}

export async function getOrderEditPolicy(orderId: string): Promise<OrderEditPolicy | null> {
  const facts = await loadFacts(prisma, orderId);
  return facts ? computeOrderEditPolicy(facts) : null;
}

export type EditResult = { ok: true } | { ok: false; status: number; message: string };

async function lockOrder(tx: Tx, orderId: string) {
  await tx.$queryRaw`SELECT id FROM "CustomerOrder" WHERE id = ${orderId} FOR UPDATE`;
}

async function note(tx: Tx, orderId: string, status: OrderStatus, actorId: string, text: string) {
  await tx.orderStatusHistory.create({ data: { orderId, changedById: actorId, fromStatus: status, toStatus: status, notes: text.slice(0, 1000) } });
}

const dec = (v: string | null | undefined) => (v === null || v === undefined ? null : new Prisma.Decimal(v));
const str = (v: Prisma.Decimal | null) => (v === null ? null : v.toString());

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

export type LinePatch = {
  originalProductDescription?: string;
  productId?: string | null;
  sapItemCodeSnapshot?: string | null;
  requestedQuantity?: string;
  requestedUnitCode?: string;
  customerUnitPrice?: string | null;
  salesNotes?: string | null;
  reason?: string | null;
};

const STRUCTURAL_FIELDS = ["originalProductDescription", "productId", "sapItemCodeSnapshot", "requestedQuantity", "requestedUnitCode"] as const;

/**
 * Milestone 68 -- the system learns from a corrected SAP product: the customer's own wording is remembered with the
 * product the person chose, so the next order with that wording is matched (lib/matching, this customer first).
 *
 * Learned only when it teaches something true: the line had no SAP product ("No SAP product match"), or it had a wrong
 * one that came from that same memory, or (Milestone 76) one the words contradict while the new one fits them. Changing one good product for another (the customer wants something else) says
 * nothing about the wording and is not learned. What was learned is listed, with who and when, by the ProductAlias
 * row and the audit event, and choosing another product later corrects it.
 */
async function rememberProduct(tx: PrismaTransactionClient, orderId: string, line: { id: string; productId: string | null; originalProductDescription: string }, productId: string, actorId: string) {
  const [order, product] = await Promise.all([tx.customerOrder.findUnique({ where: { id: orderId }, select: { customerId: true, isDemo: true } }), tx.product.findUnique({ where: { id: productId }, select: { status: true, sapItemCode: true } })]);
  const normalizedText = normalizeMatchText(line.originalProductDescription);
  if (!order || !product?.sapItemCode || product.status !== "ACTIVE" || normalizedText === "") return;
  if (line.productId !== null && (await tx.productAlias.count({ where: { customerId: order.customerId, normalizedText, productId: line.productId } })) === 0) {
    const index = await orderCatalogue();
    const wording = { text: line.originalProductDescription };
    if (!contradicts(index, wording, line.productId) || contradicts(index, wording, productId)) return;
  }
  await recordProductAlias(tx, { rawText: line.originalProductDescription, productId, customerId: order.customerId, createdById: actorId, isDemo: order.isDemo });
  await tx.auditEvent.create({ data: { actorId, action: "PRODUCT_MATCH_LEARNED", entityType: "OrderLine", entityId: line.id, beforeData: { productId: line.productId }, afterData: { wording: line.originalProductDescription, productId, customerId: order.customerId, orderId } } });
}

export async function updateOrderLine(orderId: string, lineId: string, patch: LinePatch, actorId: string): Promise<EditResult> {
  return prisma.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    const facts = await loadFacts(tx, orderId);
    if (!facts) return { ok: false as const, status: 404, message: "Order not found." };
    const policy = computeOrderEditPolicy(facts);
    if (!policy.editable) return { ok: false as const, status: 409, message: policy.lockedReason ?? "This order can no longer be edited." };

    const line = await tx.orderLine.findFirst({ where: { id: lineId, orderId } });
    if (!line) return { ok: false as const, status: 404, message: "Line not found on this order." };

    const mode = lineModeFor(policy, lineId);
    const touchesStructure = STRUCTURAL_FIELDS.some((k) => patch[k] !== undefined);
    if (mode === "none") return { ok: false as const, status: 409, message: "This line can no longer be edited." };
    if (mode === "priceAndNotes" && touchesStructure) {
      return { ok: false as const, status: 409, message: policy.pickedLineIds.includes(lineId) ? "This line has already been picked: only its price and notes can be corrected." : (policy.lockedReason ?? "Only price and notes can be corrected now.") };
    }

    if (patch.productId) {
      const product = await tx.product.findUnique({ where: { id: patch.productId }, select: { id: true } });
      if (!product) return { ok: false as const, status: 400, message: "The selected product does not exist." };
    }

    const data: Prisma.OrderLineUpdateInput = {};
    if (patch.originalProductDescription !== undefined) data.originalProductDescription = patch.originalProductDescription;
    if (patch.productId !== undefined) data.product = patch.productId ? { connect: { id: patch.productId } } : { disconnect: true };
    if (patch.sapItemCodeSnapshot !== undefined) data.sapItemCodeSnapshot = patch.sapItemCodeSnapshot;
    if (patch.requestedQuantity !== undefined) data.requestedQuantity = dec(patch.requestedQuantity)!;
    if (patch.requestedUnitCode !== undefined) data.requestedUnitCode = patch.requestedUnitCode;
    if (patch.customerUnitPrice !== undefined) data.customerUnitPrice = dec(patch.customerUnitPrice);
    if (patch.salesNotes !== undefined) data.salesNotes = patch.salesNotes;
    // M66: typing a price here settles a price the customer wrote (it stays in customerWrittenPrice).
    if (patch.customerUnitPrice && line.priceCheck === "TO_CONFIRM") {
      data.priceCheck = line.customerWrittenPrice?.equals(patch.customerUnitPrice) ? "CONFIRMED" : "CHANGED";
      data.priceCheckedAt = new Date();
    }
    // The frozen buying cost belongs to one product in one unit: when either
    // changes it is looked up again (or cleared), never carried over.
    const newProductId = patch.productId !== undefined ? patch.productId : line.productId;
    const newUnit = patch.requestedUnitCode !== undefined ? patch.requestedUnitCode : line.requestedUnitCode;
    if (newProductId !== line.productId || newUnit !== line.requestedUnitCode) {
      const orderRow = await tx.customerOrder.findUnique({ where: { id: orderId }, select: { currency: true } });
      const costs = newProductId && orderRow ? await resolveProductCosts(tx, [newProductId], orderRow.currency, new Date()) : new Map();
      const found = costForLine(costs, newProductId, newUnit);
      data.unitCost = found !== null ? dec(found) : null;
      data.unitCostSource = found !== null ? "BUYING_COST" : null;
    }
    if (Object.keys(data).length === 0) return { ok: false as const, status: 400, message: "Nothing to change." };

    const before = {
      originalProductDescription: line.originalProductDescription,
      productId: line.productId,
      sapItemCodeSnapshot: line.sapItemCodeSnapshot,
      requestedQuantity: line.requestedQuantity.toString(),
      requestedUnitCode: line.requestedUnitCode,
      customerUnitPrice: str(line.customerUnitPrice),
      salesNotes: line.salesNotes,
    };
    const updated = await tx.orderLine.update({ where: { id: lineId }, data });
    if (patch.productId && patch.productId !== line.productId) await rememberProduct(tx, orderId, line, patch.productId, actorId);
    const after = {
      originalProductDescription: updated.originalProductDescription,
      productId: updated.productId,
      sapItemCodeSnapshot: updated.sapItemCodeSnapshot,
      requestedQuantity: updated.requestedQuantity.toString(),
      requestedUnitCode: updated.requestedUnitCode,
      customerUnitPrice: str(updated.customerUnitPrice),
      salesNotes: updated.salesNotes,
    };
    const changed = (Object.keys(after) as Array<keyof typeof after>).filter((k) => before[k] !== after[k]);
    const labels: Record<string, string> = {
      originalProductDescription: "description",
      productId: "product",
      sapItemCodeSnapshot: "SAP code",
      requestedQuantity: "quantity",
      requestedUnitCode: "unit",
      customerUnitPrice: "price",
      salesNotes: "notes",
    };
    const summary = changed
      .filter((k) => k !== "productId")
      .map((k) => `${labels[k]} ${before[k] ?? "-"} -> ${after[k] ?? "-"}`)
      .join("; ");
    await note(tx, orderId, facts.status as OrderStatus, actorId, `Line ${line.lineNumber} corrected: ${summary || "product link changed"}${patch.reason ? ` (${patch.reason})` : ""}.`);
    await tx.auditEvent.create({
      data: { actorId, action: "ORDER_LINE_UPDATED", entityType: "OrderLine", entityId: lineId, beforeData: before, afterData: { ...after, reason: patch.reason ?? null, orderId } },
    });
    return { ok: true as const };
  }, TRANSACTION_OPTIONS);
}

export async function deleteOrderLine(orderId: string, lineId: string, reason: string | null, actorId: string): Promise<EditResult> {
  return prisma.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    const facts = await loadFacts(tx, orderId);
    if (!facts) return { ok: false as const, status: 404, message: "Order not found." };
    const policy = computeOrderEditPolicy(facts);
    if (lineModeFor(policy, lineId) !== "full") {
      return { ok: false as const, status: 409, message: policy.pickedLineIds.includes(lineId) ? "This line has already been picked and cannot be removed." : (policy.lockedReason ?? "Lines can no longer be removed from this order.") };
    }
    const line = await tx.orderLine.findFirst({ where: { id: lineId, orderId } });
    if (!line) return { ok: false as const, status: 404, message: "Line not found on this order." };
    const remaining = await tx.orderLine.count({ where: { orderId } });
    if (remaining <= 1) return { ok: false as const, status: 409, message: "An order needs at least one line. Cancel the order instead of removing its last line." };

    // Records that only describe this line. A picking line can exist without a pick (unpicked row of an open session).
    await tx.pickingLine.deleteMany({ where: { orderLineId: lineId, foundQuantity: null, pickedAt: null } });
    await tx.priceDecision.deleteMany({ where: { orderLineId: lineId } });
    await tx.productVerification.deleteMany({ where: { orderLineId: lineId } });
    await tx.extractedOrderLine.updateMany({ where: { resultingOrderLineId: lineId }, data: { resultingOrderLineId: null } });
    await tx.orderLine.delete({ where: { id: lineId } });

    await note(tx, orderId, facts.status as OrderStatus, actorId, `Line ${line.lineNumber} removed (${line.originalProductDescription}, ${line.requestedQuantity.toString()} ${line.requestedUnitCode})${reason ? `: ${reason}` : "."}`);
    await tx.auditEvent.create({
      data: {
        actorId,
        action: "ORDER_LINE_DELETED",
        entityType: "OrderLine",
        entityId: lineId,
        beforeData: {
          orderId,
          lineNumber: line.lineNumber,
          originalProductDescription: line.originalProductDescription,
          productId: line.productId,
          sapItemCodeSnapshot: line.sapItemCodeSnapshot,
          requestedQuantity: line.requestedQuantity.toString(),
          requestedUnitCode: line.requestedUnitCode,
          customerUnitPrice: str(line.customerUnitPrice),
          salesNotes: line.salesNotes,
        },
        afterData: { reason },
      },
    });
    return { ok: true as const };
  }, TRANSACTION_OPTIONS);
}

// ---------------------------------------------------------------------------
// Header
// ---------------------------------------------------------------------------

export type HeaderPatch = {
  customerId?: string;
  customerPoReference?: string | null;
  orderDate?: string | null;
  requestedDeliveryDate?: string | null;
  deliveryAddress?: string | null;
  internalNotes?: string | null;
  reason?: string | null;
};

const dateOrNull = (v: string | null | undefined) => (v ? new Date(`${v}T00:00:00.000Z`) : null);
const isoDay = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export async function updateOrderHeader(orderId: string, patch: HeaderPatch, actorId: string): Promise<EditResult> {
  return prisma.$transaction(async (tx) => {
    await lockOrder(tx, orderId);
    const facts = await loadFacts(tx, orderId);
    if (!facts) return { ok: false as const, status: 404, message: "Order not found." };
    const policy = computeOrderEditPolicy(facts);
    if (!policy.canEditHeader) return { ok: false as const, status: 409, message: policy.lockedReason ?? "This order can no longer be edited." };
    // Milestone 48: the customer moves only through "Change customer" (lib/order-customer-change.ts), which re-points
    // the delivery location and address, offers re-pricing, checks role, SAP state and currency, and audits it all.
    if (patch.customerId !== undefined && patch.customerId !== facts.customerId) {
      return { ok: false as const, status: 409, message: "Use Change customer to move this order to another customer." };
    }

    const order = await tx.customerOrder.findUniqueOrThrow({
      where: { id: orderId },
      select: { customerId: true, customerPoReference: true, orderDate: true, requestedDeliveryDate: true, deliveryAddress: true, internalNotes: true, customer: { select: { name: true } } },
    });

    const data: Prisma.CustomerOrderUpdateInput = {};
    const newCustomerName: string | null = null;
    if (patch.customerPoReference !== undefined) data.customerPoReference = patch.customerPoReference;
    if (patch.orderDate !== undefined) data.orderDate = dateOrNull(patch.orderDate);
    if (patch.requestedDeliveryDate !== undefined) data.requestedDeliveryDate = dateOrNull(patch.requestedDeliveryDate);
    if (patch.deliveryAddress !== undefined) data.deliveryAddress = patch.deliveryAddress;
    if (patch.internalNotes !== undefined) data.internalNotes = patch.internalNotes;
    if (Object.keys(data).length === 0) return { ok: false as const, status: 400, message: "Nothing to change." };

    if (patch.customerPoReference && !samePo(patch.customerPoReference, order.customerPoReference)) {
      const taken = await poTaken(tx, order.customerId, patch.customerPoReference, orderId);
      if (taken) return { ok: false as const, status: 409, message: poTakenMessage(taken) };
    }

    const updated = await tx.customerOrder.update({
      where: { id: orderId },
      data,
      select: { customerId: true, customerPoReference: true, orderDate: true, requestedDeliveryDate: true, deliveryAddress: true, internalNotes: true },
    });
    const before = { customer: order.customer.name, customerPoReference: order.customerPoReference, orderDate: isoDay(order.orderDate), requestedDeliveryDate: isoDay(order.requestedDeliveryDate), deliveryAddress: order.deliveryAddress, internalNotes: order.internalNotes };
    const after = { customer: newCustomerName ?? order.customer.name, customerPoReference: updated.customerPoReference, orderDate: isoDay(updated.orderDate), requestedDeliveryDate: isoDay(updated.requestedDeliveryDate), deliveryAddress: updated.deliveryAddress, internalNotes: updated.internalNotes };
    const labels: Record<string, string> = { customer: "customer", customerPoReference: "PO reference", orderDate: "order date", requestedDeliveryDate: "delivery date", deliveryAddress: "delivery address", internalNotes: "internal notes" };
    const changed = (Object.keys(after) as Array<keyof typeof after>).filter((k) => before[k] !== after[k]);
    if (changed.length > 0) {
      const summary = changed.map((k) => (k === "internalNotes" || k === "deliveryAddress" ? labels[k] : `${labels[k]} ${before[k] ?? "-"} -> ${after[k] ?? "-"}`)).join("; ");
      await note(tx, orderId, facts.status as OrderStatus, actorId, `Order details corrected: ${summary}${patch.reason ? ` (${patch.reason})` : ""}.`);
      await tx.auditEvent.create({ data: { actorId, action: "ORDER_DETAILS_UPDATED", entityType: "CustomerOrder", entityId: orderId, beforeData: before, afterData: { ...after, reason: patch.reason ?? null } } });
    }
    return { ok: true as const };
  }, TRANSACTION_OPTIONS);
}
