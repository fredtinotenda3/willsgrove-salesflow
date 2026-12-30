import "server-only";
import { NOT_A_REMOVED_COPY } from "@/lib/order-demand";
import { poTaken } from "@/lib/invoice-documents/po-search";
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { createOrderCore, generateOrderReference, isUniqueViolation, TRANSACTION_OPTIONS } from "@/lib/orders";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";
import { hashPassword } from "@/lib/auth/password";
import { classifyInvoice, type InvoiceSource } from "@/lib/invoiced-revenue/core";
import { MAX_DRAFT_LINES, parsePortalQuantity, progressSteps, trackingFor, type ProgressStep, type Tracking, type UploadLineReason } from "./core";
import { unitForProduct } from "@/lib/po-parse/units";
import { productSearchScore, searchStem, searchTokens } from "@/lib/product-queries";
import { markCustomerPrices } from "./price-check";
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

/**
 * Products a customer may order: active and real (not demo). M56: a SAP unit of measure is no longer required --
 * many SAP items carry none and state their selling unit at the end of the name ("Lettuce Each", "Apples P/KG"); the
 * unit comes from the same rule the New order page uses (sellUnit below). Where no unit can be told, the customer
 * enters one, as staff do.
 */
export const ORDERABLE: Prisma.ProductWhereInput = { status: "ACTIVE", isDemo: false };
const PRODUCT_UNIT_SELECT = { itemName: true, unitOfMeasure: true, category: true } as const;
/** The selling unit of a SAP product: its SAP unit, else the unit at the end of its name (lib/po-parse/units.ts). */
export const sellUnit = (p: { itemName: string; unitOfMeasure: string | null; category: string | null }) => unitForProduct(p) ?? "";
const isOrderableProduct = (p: { status: string; isDemo: boolean }) => p.status === "ACTIVE" && !p.isDemo;

/** Today's date in Harare (YYYY-MM-DD): the order date of a portal submission. */
export function harareToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

const CATALOGUE_PAGE = 24;
/** Read more than a page so the best matches can be ranked first. */
const CATALOGUE_READ = 600;

export type CatalogueItem = { id: string; name: string; unit: string; price: string | null; /** M66: this customer has ordered it before. */ orderedBefore?: boolean };

export async function pricesFor(p: PortalPrincipal, productIds: string[]): Promise<{ prices: Map<string, string>; currency: string | null }> {
  if (!p.pricesVisible || productIds.length === 0) return { prices: new Map(), currency: null };
  const r = await resolveCustomerPriceListPrices(prisma, p.customerId, productIds);
  return { prices: r.priceByProductId, currency: r.currencyCode };
}

export async function searchCatalogue(p: PortalPrincipal, q: string): Promise<{ items: CatalogueItem[]; currency: string | null }> {
  const term = q.trim().slice(0, 80);
  if (term.length < 2) return { items: [], currency: null };
  const words = searchTokens(term).filter((w) => w.length >= 2);
  if (words.length === 0) return { items: [], currency: null };
  const select = { id: true, ...PRODUCT_UNIT_SELECT } as const;
  // M74: the same catalogue, word stems and ranking as the Products page and the staff order form, so every order form
  // offers the same products in the same order. Only the name is searched here: SAP codes are not shown to customers.
  // Products whose name holds every word come first; only then products holding some of the words fill the rest.
  const holds = (w: string) => ({ itemName: { contains: searchStem(w), mode: "insensitive" as const } });
  const best = <T extends { itemName: string }>(rows: T[]) =>
    rows.map((r) => ({ r, score: productSearchScore(term, { itemName: r.itemName, sapItemCode: "" }) })).sort((x, y) => y.score - x.score || x.r.itemName.localeCompare(y.r.itemName)).map((x) => x.r);
  const all = best(await prisma.product.findMany({ where: { ...ORDERABLE, AND: words.map(holds) }, take: CATALOGUE_READ, orderBy: { itemName: "asc" }, select }));
  const some =
    all.length < CATALOGUE_PAGE && words.length > 1
      ? best(await prisma.product.findMany({ where: { ...ORDERABLE, id: { notIn: all.map((x) => x.id) }, OR: words.map(holds) }, orderBy: { itemName: "asc" }, take: CATALOGUE_PAGE - all.length, select }))
      : [];
  // Within each group: what this customer has ordered before, then products we have a price for, then by name. Whether
  // a price exists only sorts the list; the price itself is still returned only when prices are switched on.
  const found = [...all, ...some];
  const ids = found.map((x) => x.id);
  const [resolved, before] = await Promise.all([
    ids.length ? resolveCustomerPriceListPrices(prisma, p.customerId, ids) : null,
    ids.length ? prisma.orderLine.findMany({ where: { productId: { in: ids }, order: { customerId: p.customerId, isDemo: false } }, distinct: ["productId"], select: { productId: true } }) : [],
  ]);
  const known = new Set(before.map((b) => b.productId));
  const rank = (id: string) => (known.has(id) ? 0 : resolved?.priceByProductId.has(id) ? 1 : 2);
  const sort = <T extends { id: string }>(rows: T[]) => [...rows].sort((a, b) => rank(a.id) - rank(b.id));
  const ranked = [...sort(all), ...sort(some)].slice(0, CATALOGUE_PAGE);
  const { prices, currency } = await pricesFor(p, ranked.map((x) => x.id));
  return { items: ranked.map((x) => ({ id: x.id, name: x.itemName, unit: sellUnit(x), price: prices.get(x.id) ?? null, orderedBefore: known.has(x.id) })), currency };
}

// ---------------------------------------------------------------------------------------------------------------
// Drafts

export type DraftView = {
  id: string;
  customerPoReference: string | null;
  deliveryInstructions: string | null;
  requestedDeliveryDate: string | null;
  updatedAt: string;
  /**
   * name: the SAP product; description: the customer's own wording (null = the SAP name); unit: the unit ordered;
   * customerPrice: the price the customer wrote; price: our price-list price (only when prices are switched on).
   */
  lines: { productId: string; name: string; description: string | null; unit: string; productUnit: string; quantity: string; customerPrice: string | null; price: string | null; orderable: boolean; /** M67: Willsgrove asked for this line to be corrected. */ toFix: boolean }[];
  currency: string | null;
  /** M56: where to deliver (required to submit); suggestion = the address of this customer's latest order, if any. */
  deliveryAddress: string | null;
  deliveryAddressSuggestion: string | null;
  /** Milestone 55: the PO file this draft was read from, if any. */
  upload: { documentId: string; fileName: string } | null;
  /** Milestone 55: lines from that file still waiting for the customer to choose a product (or leave them out). */
  pending: PendingUploadLine[];
  /** M67: this draft corrects an order Willsgrove did not accept, and why. */
  corrects: { reference: string; reason: string | null } | null;
};

export type PendingUploadLine = {
  id: string;
  lineNumber: number;
  description: string;
  quantity: string | null;
  unit: string | null;
  customerPrice: string | null;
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

export type NewDraftLine = { productId: string; quantity: string; unitCode?: string | null; customerDescription?: string | null; customerUnitPrice?: string | null; toFix?: boolean };

export async function createDraft(p: PortalPrincipal, lines: NewDraftLine[] = [], details: Pick<Prisma.PortalDraftUncheckedCreateInput, "customerPoReference" | "requestedDeliveryDate" | "deliveryAddress" | "correctsOrderId"> = {}): Promise<{ ok: true; id: string } | Fail> {
  const open = await prisma.portalDraft.count({ where: { accountId: p.accountId, submittedAt: null } });
  if (open >= MAX_OPEN_DRAFTS) return { ok: false, status: 409, message: `You have ${MAX_OPEN_DRAFTS} unfinished orders. Submit or delete one first.` };
  const d = await prisma.portalDraft.create({
    data: {
      ...details,
      accountId: p.accountId,
      customerId: p.customerId,
      lines: { create: lines.map((l, i) => ({ productId: l.productId, quantity: l.quantity, position: i, unitCode: l.unitCode ?? null, customerDescription: l.customerDescription ?? null, customerUnitPrice: l.customerUnitPrice ?? null, toFix: l.toFix ?? false })) },
    },
    select: { id: true },
  });
  return { ok: true, id: d.id };
}

export async function getDraft(p: PortalPrincipal, draftId: string): Promise<DraftView | null> {
  const d = await prisma.portalDraft.findFirst({
    where: { id: draftId, accountId: p.accountId, submittedAt: null },
    select: {
      id: true, customerPoReference: true, deliveryInstructions: true, requestedDeliveryDate: true, updatedAt: true,
      deliveryAddress: true,
      correctsOrder: { select: { reference: true, statusHistory: { where: { toStatus: "REJECTED" }, orderBy: { createdAt: "desc" }, take: 1, select: { notes: true } } } },
      lines: { orderBy: { position: "asc" }, select: { toFix: true, quantity: true, unitCode: true, customerDescription: true, customerUnitPrice: true, product: { select: { id: true, status: true, isDemo: true, ...PRODUCT_UNIT_SELECT } } } },
      sourceDocument: { select: { id: true, originalFileName: true } },
      uploadLines: { where: { resolvedAt: null }, orderBy: { lineNumber: "asc" }, select: { id: true, lineNumber: true, originalDescription: true, extractedQuantity: true, extractedUnit: true, customerUnitPrice: true, reason: true, suggestedProductId: true, candidates: true } },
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
      customerPrice: u.customerUnitPrice,
      reason: u.reason as UploadLineReason,
      suggestedProductId: u.suggestedProductId,
      candidates: Array.isArray(u.candidates) ? (u.candidates as PendingUploadLine["candidates"]) : [],
    })),
    corrects: d.correctsOrder ? { reference: d.correctsOrder.reference, reason: rejectionText(d.correctsOrder.statusHistory[0]?.notes) } : null,
    deliveryAddress: d.deliveryAddress,
    deliveryAddressSuggestion: d.deliveryAddress ? null : await latestDeliveryAddress(p.customerId),
    lines: d.lines.map((l) => ({
      productId: l.product.id,
      name: l.product.itemName,
      description: l.customerDescription,
      unit: l.unitCode ?? sellUnit(l.product),
      productUnit: sellUnit(l.product),
      quantity: D(l.quantity).toString(),
      customerPrice: l.customerUnitPrice === null ? null : D(l.customerUnitPrice).toString(),
      price: prices.get(l.product.id) ?? null,
      orderable: isOrderableProduct(l.product),
      toFix: l.toFix,
    })),
  };
}

export type DraftInput = {
  customerPoReference?: string | null;
  deliveryInstructions?: string | null;
  requestedDeliveryDate?: string | null;
  deliveryAddress?: string | null;
  lines: { productId: string; quantity: string | number; unit?: string | null; description?: string | null; customerPrice?: string | number | null }[];
};

/** The delivery address of this customer's latest order (staff or portal), to suggest -- never filled in silently. */
async function latestDeliveryAddress(customerId: string): Promise<string | null> {
  const o = await prisma.customerOrder.findFirst({ where: { customerId, isDemo: false, deliveryAddress: { not: null } }, orderBy: { createdAt: "desc" }, select: { deliveryAddress: true } });
  return o?.deliveryAddress?.trim() || null;
}

const UNIT_RE = /^[A-Za-z][A-Za-z/.\- ]{0,19}$/;
const PRICE_RE = /^\d{1,10}(\.\d{1,4})?$/;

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
  const lines: NewDraftLine[] = [];
  for (const [i, l] of input.lines.entries()) {
    const qty = parsePortalQuantity(l?.quantity ?? "");
    if (typeof l?.productId !== "string" || l.productId.length > 64) return { ok: false, status: 400, message: `Line ${i + 1}: choose a product.` };
    if (!qty) return { ok: false, status: 400, message: `Line ${i + 1}: enter a quantity above zero (up to 4 decimals).` };
    const unit = typeof l.unit === "string" ? l.unit.trim().toUpperCase() : "";
    if (unit && !UNIT_RE.test(unit)) return { ok: false, status: 400, message: `Line ${i + 1}: the unit can only hold letters (for example KG, PNT, EA).` };
    const description = typeof l.description === "string" ? l.description.replace(/\s+/g, " ").trim().slice(0, 500) : "";
    const priceRaw = l.customerPrice === null || l.customerPrice === undefined ? "" : String(l.customerPrice).trim();
    if (priceRaw && !PRICE_RE.test(priceRaw)) return { ok: false, status: 400, message: `Line ${i + 1}: enter the price as a number (up to 4 decimals), or leave it empty.` };
    lines.push({ productId: l.productId, quantity: qty, unitCode: unit || null, customerDescription: description || null, customerUnitPrice: priceRaw || null });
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
    const marked = new Set((await tx.portalDraftLine.findMany({ where: { draftId, toFix: true }, select: { productId: true } })).map((l) => l.productId));
    await tx.portalDraftLine.deleteMany({ where: { draftId } });
    if (lines.length)
      await tx.portalDraftLine.createMany({
        data: lines.map((l, i) => ({ draftId, productId: l.productId, quantity: l.quantity, position: i, unitCode: l.unitCode ?? null, customerDescription: l.customerDescription ?? null, customerUnitPrice: l.customerUnitPrice ?? null, toFix: marked.has(l.productId) })),
      });
    await tx.portalDraft.update({
      where: { id: draftId },
      data: {
        customerPoReference: cleanText(input.customerPoReference, 100),
        deliveryInstructions: cleanText(input.deliveryInstructions, 1000),
        requestedDeliveryDate: date ? new Date(`${date}T00:00:00Z`) : null,
        deliveryAddress: cleanText(input.deliveryAddress, 500),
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
          select: {
            customerPoReference: true, deliveryInstructions: true, requestedDeliveryDate: true, deliveryAddress: true,
            sourceDocument: { select: { id: true, originalFileName: true } },
            _count: { select: { uploadLines: { where: { resolvedAt: null } } } },
            lines: { orderBy: { position: "asc" }, select: { quantity: true, unitCode: true, customerDescription: true, customerUnitPrice: true, product: { select: { id: true, sapItemCode: true, status: true, isDemo: true, ...PRODUCT_UNIT_SELECT } } } },
          },
        });
        if (draft._count.uploadLines > 0) return { ok: false as const, status: 409, message: `${draft._count.uploadLines} line(s) from your file still need a product. Choose one or leave the line out.` };
        if (draft.lines.length === 0) return { ok: false as const, status: 400, message: "Add at least one product before submitting." };
        // M56: the same required fields as a staff order (PO reference, delivery date, delivery address; the order date
        // is today and the salesperson is the customer's account manager -- see below).
        const today = harareToday();
        if (!draft.customerPoReference) return { ok: false as const, status: 400, message: "Enter your PO number." };
        const taken = await poTaken(tx, p.customerId, draft.customerPoReference);
        if (taken) return { ok: false as const, status: 409, message: `You already sent us an order with PO number ${taken.po} (${taken.reference}). Check the number, or ask us to change that order.` };
        if (!draft.requestedDeliveryDate) return { ok: false as const, status: 400, message: "Enter the delivery date you want." };
        const deliveryDate = draft.requestedDeliveryDate.toISOString().slice(0, 10);
        if (deliveryDate < today) return { ok: false as const, status: 400, message: "The delivery date cannot be in the past." };
        if (!draft.deliveryAddress) return { ok: false as const, status: 400, message: "Enter the delivery address." };
        const bad = draft.lines.find((l) => !isOrderableProduct(l.product));
        if (bad) return { ok: false as const, status: 409, message: `${bad.product.itemName} cannot be ordered any more. Remove it and submit again.` };
        const noUnit = draft.lines.find((l) => !(l.unitCode ?? sellUnit(l.product)));
        if (noUnit) return { ok: false as const, status: 400, message: `Enter the unit for ${noUnit.customerDescription ?? noUnit.product.itemName}.` };
        const customer = await tx.customer.findUniqueOrThrow({ where: { id: p.customerId }, select: { name: true, accountManagerId: true, accountManager: { select: { status: true } } } });
        const salespersonId = customer.accountManagerId && customer.accountManager?.status === "ACTIVE" ? customer.accountManagerId : null;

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
            orderDate: today,
            requestedDeliveryDate: deliveryDate,
            deliveryAddress: draft.deliveryAddress,
            salespersonId,
            originalSourceText: source,
            idempotencyKey: `portal-draft:${draftId}`,
            // M56: each line keeps the customer's own wording, quantity, unit and price; the product is the SAP item.
            // A line with no price of the customer's own is priced from the customer's price list by createOrderCore,
            // exactly as a staff order is (currency included); a line with neither stays unpriced for staff to price.
            lines: draft.lines.map((l) => {
              return {
                originalProductDescription: l.customerDescription ?? l.product.itemName,
                productId: l.product.id,
                sapItemCodeSnapshot: l.product.sapItemCode,
                requestedQuantity: D(l.quantity).toString(),
                requestedUnitCode: (l.unitCode ?? sellUnit(l.product)).toUpperCase(),
                customerUnitPrice: l.customerUnitPrice !== null ? D(l.customerUnitPrice).toString() : undefined,
              };
            }),
          } as Parameters<typeof createOrderCore>[2],
          systemUserId,
          false,
          { initialStatus: "AWAITING_ACCEPTANCE", portalAccountId: p.accountId, statusNote: `Submitted in the customer portal by ${p.accountName}; waiting for acceptance.` }
        );
        // M66: a price the customer wrote that is not already our price for them must be confirmed by staff.
        const toConfirm = await markCustomerPrices(tx, p.customerId, created.lines.map((l) => {
          const from = draft.lines[l.lineNumber - 1]!;
          return { lineId: l.id, productId: from.product.id, written: from.customerUnitPrice };
        }));
        await tx.portalDraft.update({ where: { id: draftId }, data: { submittedOrderId: created.id, submittedAt: new Date() } });
        // Milestone 55: the customer's own file is kept with the order, as staff uploads are.
        if (draft.sourceDocument) await tx.orderDocument.update({ where: { id: draft.sourceDocument.id }, data: { orderId: created.id, status: "CONFIRMED" } });

        // Staff are told at once: active managers and administrators, and the customer's account manager.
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
              message: `${draft.lines.length} line(s)${draft.customerPoReference ? `, PO ${draft.customerPoReference}` : ""}. ${toConfirm > 0 ? `${toConfirm} price(s) written by the customer: confirm them. ` : ""}Check it and accept it.`,
              link: `/orders/${created.id}#${toConfirm > 0 ? "customer-prices" : "accept-order"}`,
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

export type OrderListRow = { id: string; reference: string; customerPoReference: string | null; date: string; lines: number; status: string; stopped: boolean; value: string | null; currency: string; fromPortal: boolean; /** M66: for the progress bar and pictures. */ steps: ProgressStep[]; products: string[] };

export const PORTAL_PAGE_SIZE = 20;

export async function listOrders(p: PortalPrincipal, opts: { q?: string; page?: number }): Promise<{ rows: OrderListRow[]; total: number; page: number; pages: number }> {
  const q = (opts.q ?? "").trim().slice(0, 60);
  const where: Prisma.CustomerOrderWhereInput = {
    customerId: p.customerId,
    isDemo: false,
    ...NOT_A_REMOVED_COPY,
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
    select: { id: true, reference: true, customerPoReference: true, currency: true, ...TRACKING_SELECT, lines: { orderBy: { lineNumber: "asc" }, select: { requestedQuantity: true, approvedUnitPrice: true, customerUnitPrice: true, originalProductDescription: true, product: { select: { itemName: true } } } } },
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
        steps: progressSteps(t),
        products: o.lines.slice(0, 5).map((l) => l.product?.itemName ?? l.originalProductDescription),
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
  /** M67: the lines Willsgrove asked this customer to correct. */
  returnedLines: number[];
  requestedDeliveryDate: string | null;
  lines: { lineNumber: number; name: string; quantity: string; unit: string; unitPrice: string | null; value: string | null; reorderable: boolean; /** M66: the price this customer wrote, and whether Willsgrove has confirmed it. */ written: { price: string; state: "WAITING" | "CONFIRMED" | "CHANGED" } | null }[];
  value: string | null;
  invoices: { number: string; date: string | null; net: string | null; currency: string | null }[];
  /** Milestone 55: the PO file the customer uploaded for this order, if any. */
  upload: { documentId: string; fileName: string } | null;
};

export async function getOrder(p: PortalPrincipal, orderId: string): Promise<OrderDetail | null> {
  const o = await prisma.customerOrder.findFirst({
    where: { id: orderId, customerId: p.customerId, isDemo: false, ...NOT_A_REMOVED_COPY, status: { not: "DRAFT" } },
    select: {
      id: true, reference: true, customerPoReference: true, currency: true, requestedDeliveryDate: true, returnedLineNumbers: true, ...TRACKING_SELECT,
      lines: { orderBy: { lineNumber: "asc" }, select: { originalProductDescription: true, requestedQuantity: true, lineNumber: true, requestedUnitCode: true, approvedUnitPrice: true, customerUnitPrice: true, customerWrittenPrice: true, priceCheck: true, product: { select: { itemName: true, status: true, isDemo: true, unitOfMeasure: true } } } },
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
    rejectionReason: o.status === "REJECTED" ? rejectionText(o.statusHistory[0]?.notes) : null,
    returnedLines: o.status === "REJECTED" ? o.returnedLineNumbers : [],
    requestedDeliveryDate: o.requestedDeliveryDate ? o.requestedDeliveryDate.toISOString().slice(0, 10) : null,
    lines: o.lines.map((l) => {
      const price = unitPrice(l);
      return {
        lineNumber: l.lineNumber,
        name: l.product?.itemName ?? l.originalProductDescription,
        quantity: D(l.requestedQuantity).toString(),
        unit: l.requestedUnitCode,
        unitPrice: p.pricesVisible && price !== null ? D(price).toFixed(2) : null,
        value: p.pricesVisible && price !== null ? D(l.requestedQuantity).times(price).toFixed(2) : null,
        reorderable: Boolean(l.product && l.product.status === "ACTIVE" && !l.product.isDemo),
        written: l.customerWrittenPrice !== null && l.priceCheck ? { price: l.customerWrittenPrice.toString(), state: l.priceCheck === "TO_CONFIRM" ? "WAITING" as const : l.priceCheck === "CONFIRMED" ? "CONFIRMED" as const : "CHANGED" as const } : null,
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

/** The reason as staff wrote it, without the history note's opening words. */
const rejectionText = (notes: string | null | undefined) => notes?.replace(/^Not accepted: /, "") ?? null;

/** "Order again": the order's still-orderable products, at the same quantities, in a new draft. The order is untouched. */
export async function reorder(p: PortalPrincipal, orderId: string): Promise<{ ok: true; draftId: string; copied: number; skipped: number } | Fail> {
  const o = await prisma.customerOrder.findFirst({
    where: { id: orderId, customerId: p.customerId, isDemo: false },
    select: {
      id: true, status: true, returnedLineNumbers: true, customerPoReference: true, requestedDeliveryDate: true, deliveryAddress: true,
      correctionDrafts: { where: { accountId: p.accountId, submittedAt: null }, take: 1, select: { id: true } },
      lines: { orderBy: { lineNumber: "asc" }, select: { lineNumber: true, originalProductDescription: true, requestedQuantity: true, requestedUnitCode: true, customerWrittenPrice: true, product: { select: { id: true, status: true, isDemo: true, itemName: true } } } },
    },
  });
  if (!o) return notFound;
  // M67: an order that was not accepted is corrected, not started afresh: its PO number, address, date and the prices the
  // customer wrote come along, and the lines Willsgrove asked about are marked. One open correction per order.
  const correcting = o.status === "REJECTED";
  if (correcting && o.correctionDrafts[0]) return { ok: true, draftId: o.correctionDrafts[0].id, copied: o.lines.length, skipped: 0 };
  const stillAhead = o.requestedDeliveryDate && o.requestedDeliveryDate.toISOString().slice(0, 10) >= harareToday();
  // Lines with a SAP product that can still be ordered, with the customer's wording and unit as before. Old prices
  // are not copied: the new order is priced afresh.
  const copy = o.lines.filter((l) => l.product && isOrderableProduct(l.product));
  const d = await createDraft(
    p,
    copy.map((l) => ({
      productId: l.product!.id,
      quantity: D(l.requestedQuantity).toString(),
      unitCode: l.requestedUnitCode.toUpperCase(),
      customerDescription: l.originalProductDescription !== l.product!.itemName ? l.originalProductDescription : null,
      ...(correcting ? { customerUnitPrice: l.customerWrittenPrice?.toString() ?? null, toFix: o.returnedLineNumbers.includes(l.lineNumber) } : {}),
    })),
    correcting ? { correctsOrderId: o.id, customerPoReference: o.customerPoReference, deliveryAddress: o.deliveryAddress, requestedDeliveryDate: stillAhead ? o.requestedDeliveryDate : null } : {},
  );
  if (!d.ok) return d;
  return { ok: true, draftId: d.id, copied: copy.length, skipped: o.lines.length - copy.length };
}
