import "server-only";
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { createOrderCore, generateOrderReference, isUniqueViolation, TRANSACTION_OPTIONS } from "@/lib/orders";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import { hashPassword } from "@/lib/auth/password";
import { classifyInvoice, type InvoiceSource } from "@/lib/invoiced-revenue/core";
import { MAX_DRAFT_LINES, parsePortalQuantity, trackingFor, type Tracking, type UploadLineReason } from "./core";
import type { PortalPrincipal } from "./session";

/**
 * Milestone 54 -- customer portal ordering. EVERY function here takes the portal principal and scopes every query to
 * principal.customerId / principal.accountId. Nothing accepts a customer id from the request; an id belonging to
 * another customer is simply "not found". Prices are returned only when the customer's prices are switched on.
 */

type Fail = { ok: false; status: number; message: string };
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const notFound: Fail = { ok: false, status: 404, message: "Not found." };
const MAX_OPEN_DRAFTS = 20;

/** Products a customer may order: active, real (not demo), with a unit to order in. */
export const ORDERABLE: Prisma.ProductWhereInput = { status: "ACTIVE", isDemo: false, unitOfMeasure: { not: null } };

const CATALOGUE_PAGE = 20;

export type CatalogueItem = { id: string; name: string; unit: string; price: string | null };

export async function pricesFor(p: PortalPrincipal, productIds: string[]): Promise<{ prices: Map<string, string>; currency: string | null }> {
  if (!p.pricesVisible || productIds.length === 0) return { prices: new Map(), currency: null };
  const r = await resolveCustomerPriceListPrices(prisma, p.customerId, productIds);
  return { prices: r.priceByProductId, currency: r.currencyCode };
}

export async function searchCatalogue(p: PortalPrincipal, q: string): Promise<{ items: CatalogueItem[]; currency: string | null }> {
  const term = q.trim().slice(0, 80);
  if (term.length < 2) return { items: [], currency: null };
  const words = [...new Set(term.split(/\s+/).filter((w) => w.length >= 2))].slice(0, 8);
  if (words.length === 0) return { items: [], currency: null };
  const select = { id: true, itemName: true, unitOfMeasure: true } as const;
  // Products whose name holds every word come first; only then products holding some of the words fill the rest.
  // (Fetching "any word" first and ranking afterwards lets a common word push the best matches out of the page.)
  const all = await prisma.product.findMany({
    where: { ...ORDERABLE, AND: words.map((w) => ({ itemName: { contains: w, mode: "insensitive" as const } })) },
    orderBy: { itemName: "asc" },
    take: CATALOGUE_PAGE,
    select,
  });
  const some =
    all.length < CATALOGUE_PAGE && words.length > 1
      ? await prisma.product.findMany({
          where: { ...ORDERABLE, id: { notIn: all.map((x) => x.id) }, OR: words.map((w) => ({ itemName: { contains: w, mode: "insensitive" as const } })) },
          orderBy: { itemName: "asc" },
          take: CATALOGUE_PAGE - all.length,
          select,
        })
      : [];
  const ranked = [...all, ...some];
  const { prices, currency } = await pricesFor(p, ranked.map((x) => x.id));
  return { items: ranked.map((x) => ({ id: x.id, name: x.itemName, unit: x.unitOfMeasure!, price: prices.get(x.id) ?? null })), currency };
}

// ---------------------------------------------------------------------------------------------------------------
// Drafts

export type DraftView = {
  id: string;
  customerPoReference: string | null;
  deliveryInstructions: string | null;
  requestedDeliveryDate: string | null;
  updatedAt: string;
  lines: { productId: string; name: string; unit: string; quantity: string; price: string | null; orderable: boolean }[];
  currency: string | null;
  /** Milestone 55: the PO file this draft was read from, if any. */
  upload: { documentId: string; fileName: string } | null;
  /** Milestone 55: lines from that file still waiting for the customer to choose a product (or leave them out). */
  pending: PendingUploadLine[];
};

export type PendingUploadLine = {
  id: string;
  lineNumber: number;
  description: string;
  quantity: string | null;
  unit: string | null;
  reason: UploadLineReason;
  suggestedProductId: string | null;
  candidates: { productId: string; name: string; unit: string }[];
};

export async function listDrafts(p: PortalPrincipal) {
  const drafts = await prisma.portalDraft.findMany({
    where: { accountId: p.accountId, submittedAt: null },
    orderBy: { updatedAt: "desc" },
    take: MAX_OPEN_DRAFTS,
    select: { id: true, customerPoReference: true, updatedAt: true, _count: { select: { lines: true } } },
  });
  return drafts.map((d) => ({ id: d.id, customerPoReference: d.customerPoReference, updatedAt: d.updatedAt.toISOString(), lines: d._count.lines }));
}

export async function createDraft(p: PortalPrincipal, lines: { productId: string; quantity: string }[] = []): Promise<{ ok: true; id: string } | Fail> {
  const open = await prisma.portalDraft.count({ where: { accountId: p.accountId, submittedAt: null } });
  if (open >= MAX_OPEN_DRAFTS) return { ok: false, status: 409, message: `You have ${MAX_OPEN_DRAFTS} unfinished orders. Submit or delete one first.` };
  const d = await prisma.portalDraft.create({
    data: { accountId: p.accountId, customerId: p.customerId, lines: { create: lines.map((l, i) => ({ productId: l.productId, quantity: l.quantity, position: i })) } },
    select: { id: true },
  });
  return { ok: true, id: d.id };
}

export async function getDraft(p: PortalPrincipal, draftId: string): Promise<DraftView | null> {
  const d = await prisma.portalDraft.findFirst({
    where: { id: draftId, accountId: p.accountId, submittedAt: null },
    select: {
      id: true, customerPoReference: true, deliveryInstructions: true, requestedDeliveryDate: true, updatedAt: true,
      lines: { orderBy: { position: "asc" }, select: { quantity: true, product: { select: { id: true, itemName: true, unitOfMeasure: true, status: true, isDemo: true } } } },
      sourceDocument: { select: { id: true, originalFileName: true } },
      uploadLines: { where: { resolvedAt: null }, orderBy: { lineNumber: "asc" }, select: { id: true, lineNumber: true, originalDescription: true, extractedQuantity: true, extractedUnit: true, reason: true, suggestedProductId: true, candidates: true } },
    },
  });
  if (!d) return null;
  const { prices, currency } = await pricesFor(p, d.lines.map((l) => l.product.id));
  return {
    id: d.id,
    customerPoReference: d.customerPoReference,
    deliveryInstructions: d.deliveryInstructions,
    requestedDeliveryDate: d.requestedDeliveryDate ? d.requestedDeliveryDate.toISOString().slice(0, 10) : null,
    updatedAt: d.updatedAt.toISOString(),
    currency,
    upload: d.sourceDocument ? { documentId: d.sourceDocument.id, fileName: d.sourceDocument.originalFileName } : null,
    pending: d.uploadLines.map((u) => ({
      id: u.id,
      lineNumber: u.lineNumber,
      description: u.originalDescription,
      quantity: u.extractedQuantity,
      unit: u.extractedUnit,
      reason: u.reason as UploadLineReason,
      suggestedProductId: u.suggestedProductId,
      candidates: Array.isArray(u.candidates) ? (u.candidates as PendingUploadLine["candidates"]) : [],
    })),
    lines: d.lines.map((l) => ({
      productId: l.product.id,
      name: l.product.itemName,
      unit: l.product.unitOfMeasure ?? "",
      quantity: D(l.quantity).toString(),
      price: prices.get(l.product.id) ?? null,
      orderable: l.product.status === "ACTIVE" && !l.product.isDemo && l.product.unitOfMeasure !== null,
    })),
  };
}

export type DraftInput = {
  customerPoReference?: string | null;
  deliveryInstructions?: string | null;
  requestedDeliveryDate?: string | null;
  lines: { productId: string; quantity: string | number }[];
};

function cleanText(v: string | null | undefined, max: number): string | null {
  const t = (v ?? "").trim();
  return t ? t.slice(0, max) : null;
}

async function lockOwnDraft(tx: PrismaTransactionClient, p: PortalPrincipal, draftId: string) {
  await tx.$queryRaw`SELECT "id" FROM "PortalDraft" WHERE "id" = ${draftId} FOR UPDATE`;
  return tx.portalDraft.findFirst({ where: { id: draftId, accountId: p.accountId }, select: { id: true, submittedAt: true, submittedOrderId: true } });
}

/** Replaces the draft's details and lines. Unknown or non-orderable products are refused, never guessed. */
export async function saveDraft(p: PortalPrincipal, draftId: string, input: DraftInput): Promise<{ ok: true } | Fail> {
  if (!Array.isArray(input.lines)) return { ok: false, status: 400, message: "Lines are missing." };
  if (input.lines.length > MAX_DRAFT_LINES) return { ok: false, status: 400, message: `An order can have at most ${MAX_DRAFT_LINES} lines.` };
  const lines: { productId: string; quantity: string }[] = [];
  for (const [i, l] of input.lines.entries()) {
    const qty = parsePortalQuantity(l?.quantity ?? "");
    if (typeof l?.productId !== "string" || l.productId.length > 64) return { ok: false, status: 400, message: `Line ${i + 1}: choose a product.` };
    if (!qty) return { ok: false, status: 400, message: `Line ${i + 1}: enter a quantity above zero (up to 4 decimals).` };
    lines.push({ productId: l.productId, quantity: qty });
  }
  const date = input.requestedDeliveryDate ? String(input.requestedDeliveryDate) : null;
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) return { ok: false, status: 400, message: "Enter a valid delivery date." };
  const ids = [...new Set(lines.map((l) => l.productId))];
  const found = ids.length ? await prisma.product.findMany({ where: { id: { in: ids }, ...ORDERABLE }, select: { id: true } }) : [];
  if (found.length !== ids.length) return { ok: false, status: 400, message: "One of the products cannot be ordered any more. Remove it and try again." };

  return prisma.$transaction(async (tx) => {
    const d = await lockOwnDraft(tx, p, draftId);
    if (!d) return notFound;
    if (d.submittedAt) return { ok: false as const, status: 409, message: "This order has already been submitted." };
    await tx.portalDraftLine.deleteMany({ where: { draftId } });
    if (lines.length) await tx.portalDraftLine.createMany({ data: lines.map((l, i) => ({ draftId, productId: l.productId, quantity: l.quantity, position: i })) });
    await tx.portalDraft.update({
      where: { id: draftId },
      data: {
        customerPoReference: cleanText(input.customerPoReference, 100),
        deliveryInstructions: cleanText(input.deliveryInstructions, 1000),
        requestedDeliveryDate: date ? new Date(`${date}T00:00:00Z`) : null,
      },
    });
    return { ok: true as const };
  });
}

export async function deleteDraft(p: PortalPrincipal, draftId: string): Promise<{ ok: true } | Fail> {
  const r = await prisma.portalDraft.deleteMany({ where: { id: draftId, accountId: p.accountId, submittedAt: null } });
  return r.count === 1 ? { ok: true } : notFound;
}

import { PORTAL_SYSTEM_EMAIL } from "./system-user";

/**
 * The staff-side "created by" of a portal order. An INACTIVE system user with a random, never-disclosed password:
 * it can never sign in (login and every session check require ACTIVE) and never has a session. Who actually placed
 * the order is CustomerOrder.portalAccountId.
 */
export async function portalSystemUserId(): Promise<string> {
  const existing = await prisma.user.findUnique({ where: { email: PORTAL_SYSTEM_EMAIL }, select: { id: true } });
  if (existing) return existing.id;
  const passwordHash = await hashPassword(randomBytes(48).toString("base64url"));
  const u = await prisma.user.upsert({
    where: { email: PORTAL_SYSTEM_EMAIL },
    create: { email: PORTAL_SYSTEM_EMAIL, name: "Customer portal", passwordHash, role: "SALESPERSON", status: "INACTIVE", mustChangePassword: true },
    update: {},
    select: { id: true },
  });
  return u.id;
}

/**
 * Submits a draft as an order, once. It goes through the same createOrderCore as every other order (prices from the
 * customer's price list, buying-cost snapshot, history, audit) and starts AWAITING_ACCEPTANCE. The draft is locked,
 * and the order carries an idempotency key derived from the draft, so a double click or a retried request can never
 * create two orders.
 */
export async function submitDraft(p: PortalPrincipal, draftId: string): Promise<{ ok: true; orderId: string; reference: string } | Fail> {
  const systemUserId = await portalSystemUserId();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        const d = await lockOwnDraft(tx, p, draftId);
        if (!d) return notFound;
        if (d.submittedOrderId) {
          const existing = await tx.customerOrder.findUnique({ where: { id: d.submittedOrderId }, select: { id: true, reference: true } });
          return { ok: true as const, orderId: existing!.id, reference: existing!.reference };
        }
        const draft = await tx.portalDraft.findUniqueOrThrow({
          where: { id: draftId },
          select: { customerPoReference: true, deliveryInstructions: true, requestedDeliveryDate: true, sourceDocument: { select: { id: true, originalFileName: true } }, _count: { select: { uploadLines: { where: { resolvedAt: null } } } }, lines: { orderBy: { position: "asc" }, select: { quantity: true, product: { select: { id: true, itemName: true, sapItemCode: true, unitOfMeasure: true, status: true, isDemo: true } } } } },
        });
        if (draft._count.uploadLines > 0) return { ok: false as const, status: 409, message: `${draft._count.uploadLines} line(s) from your file still need a product. Choose one or leave the line out.` };
        if (draft.lines.length === 0) return { ok: false as const, status: 400, message: "Add at least one product before submitting." };
        const bad = draft.lines.find((l) => l.product.status !== "ACTIVE" || l.product.isDemo || !l.product.unitOfMeasure);
        if (bad) return { ok: false as const, status: 409, message: `${bad.product.itemName} cannot be ordered any more. Remove it and submit again.` };

        const reference = generateOrderReference();
        const source = [
          `Ordered in the customer portal by ${p.accountName} (${p.email}).`,
          draft.sourceDocument ? `Read from the customer's uploaded file "${draft.sourceDocument.originalFileName}" and checked by the customer.` : null,
          draft.deliveryInstructions ? `Delivery instructions: ${draft.deliveryInstructions}` : null,
        ].filter(Boolean).join("\n");
        const created = await createOrderCore(
          tx,
          reference,
          {
            customerId: p.customerId,
            customerPoReference: draft.customerPoReference,
            source: "CUSTOMER_PORTAL",
            requestedDeliveryDate: draft.requestedDeliveryDate ? draft.requestedDeliveryDate.toISOString().slice(0, 10) : undefined,
            originalSourceText: source,
            idempotencyKey: `portal-draft:${draftId}`,
            lines: draft.lines.map((l) => ({
              originalProductDescription: l.product.itemName,
              productId: l.product.id,
              sapItemCodeSnapshot: l.product.sapItemCode,
              requestedQuantity: D(l.quantity).toString(),
              requestedUnitCode: l.product.unitOfMeasure!,
            })),
          } as Parameters<typeof createOrderCore>[2],
          systemUserId,
          false,
          { initialStatus: "AWAITING_ACCEPTANCE", portalAccountId: p.accountId, statusNote: `Submitted in the customer portal by ${p.accountName}; waiting for acceptance.` }
        );
        await tx.portalDraft.update({ where: { id: draftId }, data: { submittedOrderId: created.id, submittedAt: new Date() } });
        // Milestone 55: the customer's own file is kept with the order, as staff uploads are.
        if (draft.sourceDocument) await tx.orderDocument.update({ where: { id: draft.sourceDocument.id }, data: { orderId: created.id, status: "CONFIRMED" } });

        // Staff are told at once: active managers and administrators, and the customer's account manager.
        const customer = await tx.customer.findUniqueOrThrow({ where: { id: p.customerId }, select: { name: true, accountManagerId: true } });
        const staff = await tx.user.findMany({
          where: { status: "ACTIVE", OR: [{ role: { in: ["SALES_MANAGER", "ADMINISTRATOR"] } }, ...(customer.accountManagerId ? [{ id: customer.accountManagerId }] : [])] },
          select: { id: true },
        });
        if (staff.length) {
          await tx.notification.createMany({
            data: staff.map((s) => ({
              userId: s.id,
              type: "PORTAL_ORDER_SUBMITTED" as const,
              title: `New portal order ${reference} from ${customer.name}`,
              message: `${draft.lines.length} line(s)${draft.customerPoReference ? `, PO ${draft.customerPoReference}` : ""}. Check it and accept it before picking.`,
              link: `/orders/${created.id}`,
            })),
          });
        }
        await tx.auditEvent.create({ data: { actorId: null, action: "PORTAL_ORDER_SUBMITTED", entityType: "CustomerOrder", entityId: created.id, afterData: { portalAccountId: p.accountId, draftId, reference, lines: draft.lines.length } } });
        return { ok: true as const, orderId: created.id, reference };
      }, TRANSACTION_OPTIONS);
    } catch (error) {
      if (isUniqueViolation(error) && attempt < 2) continue; // reference collision, or the same draft submitted twice at once
      if (isUniqueViolation(error)) {
        const done = await prisma.portalDraft.findFirst({ where: { id: draftId, accountId: p.accountId }, select: { submittedOrder: { select: { id: true, reference: true } } } });
        if (done?.submittedOrder) return { ok: true, orderId: done.submittedOrder.id, reference: done.submittedOrder.reference };
      }
      throw error;
    }
  }
  return { ok: false, status: 500, message: "The order could not be submitted. Try again." };
}

// ---------------------------------------------------------------------------------------------------------------
// History and tracking

const unitPrice = (l: { approvedUnitPrice: Prisma.Decimal | null; customerUnitPrice: Prisma.Decimal | null }) => l.approvedUnitPrice ?? l.customerUnitPrice;

function orderValue(lines: { requestedQuantity: Prisma.Decimal; approvedUnitPrice: Prisma.Decimal | null; customerUnitPrice: Prisma.Decimal | null }[]): string | null {
  if (lines.length === 0 || lines.some((l) => unitPrice(l) === null)) return null;
  return lines.reduce((s, l) => s.plus(D(l.requestedQuantity).times(unitPrice(l)!)), D(0)).toFixed(2);
}

export const TRACKING_SELECT = {
  status: true,
  source: true,
  receivedAt: true,
  createdAt: true,
  acceptedAt: true,
  pickingSessions: { orderBy: { createdAt: "asc" as const }, select: { createdAt: true, status: true, authorizedAt: true } },
  dispatchRecords: { where: { status: { not: "CANCELLED" as const } }, select: { departedAt: true, deliveryRecord: { select: { recordedAt: true } } } },
} satisfies Prisma.CustomerOrderSelect;

export type TrackingRow = Prisma.CustomerOrderGetPayload<{ select: typeof TRACKING_SELECT }>;

function minDate(dates: (Date | null | undefined)[]): Date | null {
  const ds = dates.filter((d): d is Date => d instanceof Date);
  return ds.length ? new Date(Math.min(...ds.map((d) => d.getTime()))) : null;
}

export function tracking(o: TrackingRow, invoicedAt: Date | null): Tracking {
  return trackingFor({
    status: o.status,
    fromPortal: o.source === "CUSTOMER_PORTAL",
    receivedAt: o.receivedAt ?? o.createdAt,
    acceptedAt: o.acceptedAt,
    pickingStartedAt: minDate(o.pickingSessions.map((s) => s.createdAt)),
    pickedAt: minDate(o.pickingSessions.filter((s) => s.status === "AUTHORIZED").map((s) => s.authorizedAt)),
    invoicedAt,
    dispatchedAt: minDate(o.dispatchRecords.map((d) => d.departedAt)),
    deliveredAt: minDate(o.dispatchRecords.map((d) => d.deliveryRecord?.recordedAt)),
  });
}

/** Verified SAP invoices only (not cancelled, not typed into SalesFlow), linked to the order by a line or by assignment. */
export async function invoicesFor(orderIds: string[]) {
  if (orderIds.length === 0) return [];
  return prisma.sapInvoice.findMany({
    where: {
      isCancelledOrReversed: false,
      source: { not: "SALESFLOW_RECORD" },
      OR: [{ assignedOrderId: { in: orderIds } }, { lines: { some: { matchedOrderId: { in: orderIds } } } }],
    },
    orderBy: [{ invoiceDate: "asc" }, { createdAt: "asc" }],
    select: { id: true, sapDocNum: true, invoiceDate: true, createdAt: true, currencyCode: true, source: true, subtotal: true, taxTotal: true, total: true, assignedOrderId: true, lines: { select: { matchedOrderId: true, lineTotal: true, netAmount: true } } },
  });
}

export const invoiceOrders = (inv: { assignedOrderId: string | null; lines: { matchedOrderId: string | null }[] }) => new Set([inv.assignedOrderId, ...inv.lines.map((l) => l.matchedOrderId)].filter((x): x is string => Boolean(x)));

export type OrderListRow = { id: string; reference: string; customerPoReference: string | null; date: string; lines: number; status: string; stopped: boolean; value: string | null; currency: string; fromPortal: boolean };

export const PORTAL_PAGE_SIZE = 20;

export async function listOrders(p: PortalPrincipal, opts: { q?: string; page?: number }): Promise<{ rows: OrderListRow[]; total: number; page: number; pages: number }> {
  const q = (opts.q ?? "").trim().slice(0, 60);
  const where: Prisma.CustomerOrderWhereInput = {
    customerId: p.customerId,
    isDemo: false,
    status: { not: "DRAFT" },
    ...(q ? { OR: [{ reference: { contains: q, mode: "insensitive" } }, { customerPoReference: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const total = await prisma.customerOrder.count({ where });
  const pages = Math.max(1, Math.ceil(total / PORTAL_PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.floor(opts.page ?? 1)), pages);
  const orders = await prisma.customerOrder.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * PORTAL_PAGE_SIZE,
    take: PORTAL_PAGE_SIZE,
    select: { id: true, reference: true, customerPoReference: true, currency: true, ...TRACKING_SELECT, lines: { select: { requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true } } },
  });
  const invoices = await invoicesFor(orders.map((o) => o.id));
  return {
    total,
    page,
    pages,
    rows: orders.map((o) => {
      const first = invoices.find((i) => invoiceOrders(i).has(o.id));
      const t = tracking(o, first ? first.invoiceDate ?? first.createdAt : null);
      return {
        id: o.id,
        reference: o.reference,
        customerPoReference: o.customerPoReference,
        date: (o.receivedAt ?? o.createdAt).toISOString(),
        lines: o.lines.length,
        status: t.current,
        stopped: t.stopped !== null,
        value: p.pricesVisible ? orderValue(o.lines) : null,
        currency: o.currency,
        fromPortal: o.source === "CUSTOMER_PORTAL",
      };
    }),
  };
}

export type OrderDetail = {
  id: string;
  reference: string;
  customerPoReference: string | null;
  date: string;
  currency: string;
  fromPortal: boolean;
  tracking: Tracking;
  rejectionReason: string | null;
  requestedDeliveryDate: string | null;
  lines: { name: string; quantity: string; unit: string; unitPrice: string | null; value: string | null; reorderable: boolean }[];
  value: string | null;
  invoices: { number: string; date: string | null; net: string | null; currency: string | null }[];
  /** Milestone 55: the PO file the customer uploaded for this order, if any. */
  upload: { documentId: string; fileName: string } | null;
};

export async function getOrder(p: PortalPrincipal, orderId: string): Promise<OrderDetail | null> {
  const o = await prisma.customerOrder.findFirst({
    where: { id: orderId, customerId: p.customerId, isDemo: false, status: { not: "DRAFT" } },
    select: {
      id: true, reference: true, customerPoReference: true, currency: true, requestedDeliveryDate: true, ...TRACKING_SELECT,
      lines: { orderBy: { lineNumber: "asc" }, select: { originalProductDescription: true, requestedQuantity: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true, product: { select: { itemName: true, status: true, isDemo: true, unitOfMeasure: true } } } },
      statusHistory: { where: { toStatus: "REJECTED" }, orderBy: { createdAt: "desc" }, take: 1, select: { notes: true } },
      portalDraft: { select: { accountId: true, sourceDocument: { select: { id: true, originalFileName: true } } } },
    },
  });
  if (!o) return null;
  const invoices = await invoicesFor([o.id]);
  const first = invoices[0];
  return {
    id: o.id,
    reference: o.reference,
    customerPoReference: o.customerPoReference,
    date: (o.receivedAt ?? o.createdAt).toISOString(),
    currency: o.currency,
    fromPortal: o.source === "CUSTOMER_PORTAL",
    tracking: tracking(o, first ? first.invoiceDate ?? first.createdAt : null),
    rejectionReason: o.status === "REJECTED" ? o.statusHistory[0]?.notes ?? null : null,
    requestedDeliveryDate: o.requestedDeliveryDate ? o.requestedDeliveryDate.toISOString().slice(0, 10) : null,
    lines: o.lines.map((l) => {
      const price = unitPrice(l);
      return {
        name: l.product?.itemName ?? l.originalProductDescription,
        quantity: D(l.requestedQuantity).toString(),
        unit: l.requestedUnitCode,
        unitPrice: p.pricesVisible && price !== null ? D(price).toFixed(2) : null,
        value: p.pricesVisible && price !== null ? D(l.requestedQuantity).times(price).toFixed(2) : null,
        reorderable: Boolean(l.product && l.product.status === "ACTIVE" && !l.product.isDemo && l.product.unitOfMeasure),
      };
    }),
    value: p.pricesVisible ? orderValue(o.lines) : null,
    invoices: invoices.map((inv) => {
      const b = classifyInvoice({ source: inv.source as InvoiceSource, subtotal: inv.subtotal, taxTotal: inv.taxTotal, total: inv.total, lines: inv.lines });
      return { number: inv.sapDocNum, date: inv.invoiceDate ? inv.invoiceDate.toISOString().slice(0, 10) : null, net: p.pricesVisible ? b.net : null, currency: inv.currencyCode };
    }),
    upload: o.portalDraft?.accountId === p.accountId && o.portalDraft.sourceDocument ? { documentId: o.portalDraft.sourceDocument.id, fileName: o.portalDraft.sourceDocument.originalFileName } : null,
  };
}

/** "Order again": the order's still-orderable products, at the same quantities, in a new draft. The order is untouched. */
export async function reorder(p: PortalPrincipal, orderId: string): Promise<{ ok: true; draftId: string; copied: number; skipped: number } | Fail> {
  const o = await prisma.customerOrder.findFirst({
    where: { id: orderId, customerId: p.customerId, isDemo: false },
    select: { lines: { orderBy: { lineNumber: "asc" }, select: { requestedQuantity: true, requestedUnitCode: true, product: { select: { id: true, status: true, isDemo: true, unitOfMeasure: true } } } } },
  });
  if (!o) return notFound;
  const copy = o.lines.filter((l) => l.product && l.product.status === "ACTIVE" && !l.product.isDemo && l.product.unitOfMeasure && l.product.unitOfMeasure.toUpperCase() === l.requestedUnitCode.toUpperCase());
  const d = await createDraft(p, copy.map((l) => ({ productId: l.product!.id, quantity: D(l.requestedQuantity).toString() })));
  if (!d.ok) return d;
  return { ok: true, draftId: d.id, copied: copy.length, skipped: o.lines.length - copy.length };
}
