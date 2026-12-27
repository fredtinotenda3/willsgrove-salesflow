import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { currentBusinessDateInHarare } from "@/lib/reporting/customer-recency";
import { normalizePrice, pickShownEntry, sellingStateOf, validateUnitPrice, type SellingState } from "@/lib/pricing/price-core";
import { aliasKey, buildProductIndex, rankCandidates, unitFromName, type Candidate, type MatchStatus } from "@/lib/pricing/sheet-match-core";
import type { SheetRow } from "@/lib/pricing/sheet-match-core";
import { crossCheckFlags, indexCatalogue, reconcileBook, summariseBook, wrongBookReason, type BookLayout, type BookRow, type BookSummary, type CatalogueIndex, type CatalogueProduct, type Confidence, type MatchMethod, type RowOutcome, type Suggestion } from "@/lib/pricing/price-book-core";
import type { PriceBookFile } from "@/lib/pricing/sheet-file";
import { followerMessage, leaderOf, linksForProducts, syncLinkedPrices, type LinkInfo } from "@/lib/pricing/price-links";

/**
 * Milestone 20 -- the Prices workspace: selling prices (price list entries)
 * and buying costs (dated product costs), one simple set of operations each.
 *
 * Rules that keep price history honest:
 *  - a price is never edited under an order: orders copy the price onto the
 *    order line when they are created, so every change here affects only
 *    FUTURE orders;
 *  - "Price changed from <date>" ends the old price the day before and starts
 *    the new one, so the old price stays on record;
 *  - "Fix a mistake" replaces the price in place (audited with before/after);
 *  - buying costs are append-only: a change is a newer dated row, and the
 *    cost that applied on a trip's date never changes afterwards.
 * Every write and its AuditEvent commit in one transaction.
 */

export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; status: number; message: string };
const fail = (status: number, message: string) => ({ ok: false as const, status, message });

export const PRICES_PAGE_SIZE = 10;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function isRealDate(value: string): boolean {
  return ISO.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
const dayStart = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
/** A price "valid to" a day is valid through the whole of that day (prices are looked up by timestamp). */
const dayEnd = (iso: string) => new Date(`${iso}T23:59:59.999Z`);
const dayBefore = (iso: string) => new Date(dayStart(iso).getTime() - 86_400_000).toISOString().slice(0, 10);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);
export const businessToday = () => currentBusinessDateInHarare();

// ---------------------------------------------------------------------------
// Product search (used by every "pick a product" box)
// ---------------------------------------------------------------------------

export type ProductHit = { id: string; code: string; name: string; unit: string | null; category: string | null };

export async function searchProducts(query: string, limit = 12): Promise<ProductHit[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const rows = await prisma.product.findMany({
    where: { status: "ACTIVE", isDemo: false, OR: [{ itemName: { contains: q, mode: "insensitive" } }, { sapItemCode: { contains: q, mode: "insensitive" } }] },
    orderBy: [{ itemName: "asc" }],
    take: limit,
    select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true, category: true },
  });
  return rows.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure, category: p.category }));
}

// ---------------------------------------------------------------------------
// Selling prices
// ---------------------------------------------------------------------------

export type { SellingState };
/**
 * One row of the Selling tab. In the product view (the default) every product
 * is listed; one with no price on the chosen list has `id`, `unitPrice` and
 * `validFrom` null and state "NONE". In the history views each row is a real
 * price entry and those three are always set.
 */
export type SellingRow = { id: string | null; productId: string | null; code: string; name: string | null; unit: string | null; unitPrice: string | null; validFrom: string | null; validTo: string | null; state: SellingState; follows: LinkInfo | null; followers: number };
export type PricedSellingRow = SellingRow & { id: string; unitPrice: string; validFrom: string };
export type SellingFilter = "products" | "current" | "ended" | "all";
export const SELLING_FILTERS: readonly SellingFilter[] = ["products", "current", "ended", "all"];


const stateOf = sellingStateOf;

export async function listSellingLists() {
  const lists = await prisma.priceList.findMany({
    where: { status: "ACTIVE", isDemo: false },
    orderBy: { code: "asc" },
    select: { id: true, code: true, name: true, currencyCode: true, _count: { select: { entries: true, customers: true } } },
  });
  return lists.map((l) => ({ id: l.id, code: l.code, name: l.name, currencyCode: l.currencyCode, entries: l._count.entries, customers: l._count.customers }));
}

export async function listSellingPrices(args: { priceListId: string; q?: string; filter?: SellingFilter; page?: number }): Promise<{ rows: SellingRow[]; total: number; page: number; pageSize: number; currentCount: number }> {
  const now = new Date();
  const page = Math.max(1, args.page ?? 1);
  const q = args.q?.trim();
  if (!args.filter || args.filter === "products") return listSellingProducts({ priceListId: args.priceListId, q, page, now });
  const base: Prisma.PriceListEntryWhereInput = {
    priceListId: args.priceListId,
    ...(q ? { OR: [{ sapItemCodeSnapshot: { contains: q, mode: "insensitive" } }, { product: { itemName: { contains: q, mode: "insensitive" } } }] } : {}),
  };
  const stateWhere: Prisma.PriceListEntryWhereInput =
    args.filter === "ended" ? { validTo: { lt: now } } : args.filter === "all" ? {} : { validFrom: { lte: new Date("9999-12-31") }, OR: [{ validTo: null }, { validTo: { gte: now } }] };
  const where: Prisma.PriceListEntryWhereInput = { AND: [base, stateWhere] };
  const [entries, total, currentCount] = await Promise.all([
    prisma.priceListEntry.findMany({
      where,
      orderBy: [{ product: { itemName: "asc" } }, { validFrom: "desc" }],
      skip: (page - 1) * PRICES_PAGE_SIZE,
      take: PRICES_PAGE_SIZE,
      select: { id: true, productId: true, sapItemCodeSnapshot: true, unitPrice: true, validFrom: true, validTo: true, product: { select: { itemName: true, unitOfMeasure: true } } },
    }),
    prisma.priceListEntry.count({ where }),
    prisma.priceListEntry.count({ where: { priceListId: args.priceListId, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gte: now } }] } }),
  ]);
  const links = await linksForProducts(args.priceListId, [...new Set(entries.map((e) => e.productId).filter((x): x is string => !!x))]);
  return {
    rows: entries.map((e) => ({ id: e.id, productId: e.productId, code: e.sapItemCodeSnapshot, name: e.product?.itemName ?? null, unit: e.product?.unitOfMeasure ?? null, unitPrice: e.unitPrice.toString(), validFrom: isoDay(e.validFrom), validTo: e.validTo ? isoDay(e.validTo) : null, state: stateOf(e.validFrom, e.validTo, now), follows: e.productId ? (links.follows.get(e.productId) ?? null) : null, followers: e.productId ? (links.followers.get(e.productId) ?? 0) : 0 })),
    total,
    page,
    pageSize: PRICES_PAGE_SIZE,
    currentCount,
  };
}

/**
 * Product view: the same product catalogue the Buying tab lists (active, real
 * products, searchable by name or code), each with its price on this list and
 * its own unit. Only the price columns differ between the two tabs.
 */
async function listSellingProducts(args: { priceListId: string; q?: string; page: number; now: Date }) {
  const { priceListId, q, page, now } = args;
  const where: Prisma.ProductWhereInput = {
    status: "ACTIVE",
    isDemo: false,
    ...(q ? { OR: [{ itemName: { contains: q, mode: "insensitive" } }, { sapItemCode: { contains: q, mode: "insensitive" } }] } : {}),
  };
  const [products, total, currentCount] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: [{ itemName: "asc" }, { sapItemCode: "asc" }],
      skip: (page - 1) * PRICES_PAGE_SIZE,
      take: PRICES_PAGE_SIZE,
      select: {
        id: true,
        sapItemCode: true,
        itemName: true,
        unitOfMeasure: true,
        priceListEntries: { where: { priceListId }, select: { id: true, unitPrice: true, validFrom: true, validTo: true } },
      },
    }),
    prisma.product.count({ where }),
    prisma.priceListEntry.count({ where: { priceListId, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gte: now } }] } }),
  ]);
  const links = await linksForProducts(priceListId, products.map((p) => p.id));
  const rows: SellingRow[] = products.map((p) => {
    const shown = pickShownEntry(p.priceListEntries, now);
    return {
      id: shown?.entry.id ?? null,
      productId: p.id,
      code: p.sapItemCode,
      name: p.itemName,
      unit: p.unitOfMeasure,
      unitPrice: shown ? shown.entry.unitPrice.toString() : null,
      validFrom: shown ? isoDay(shown.entry.validFrom) : null,
      validTo: shown?.entry.validTo ? isoDay(shown.entry.validTo) : null,
      state: shown?.state ?? "NONE",
      follows: links.follows.get(p.id) ?? null,
      followers: links.followers.get(p.id) ?? 0,
    };
  });
  return { rows, total, page, pageSize: PRICES_PAGE_SIZE, currentCount };
}

type TxClient = PrismaTransactionClient;

async function openEntryFor(tx: TxClient, priceListId: string, productId: string, code: string, from: Date) {
  // Any entry for this product on this list that is still open on or after the new start overlaps it.
  return tx.priceListEntry.findFirst({
    where: { priceListId, OR: [{ productId }, { sapItemCodeSnapshot: code }], AND: [{ OR: [{ validTo: null }, { validTo: { gte: from } }] }] },
    orderBy: { validFrom: "desc" },
    select: { id: true, unitPrice: true, validFrom: true, validTo: true },
  });
}

export async function addSellingPrice(input: { priceListId: string; productId: string; unitPrice: string; validFrom?: string }, actorId: string): Promise<Result<{ id: string }>> {
  const price = validateUnitPrice(input.unitPrice);
  if (!price.ok) return fail(400, price.message);
  const from = input.validFrom ?? businessToday();
  if (!isRealDate(from)) return fail(400, "Use a date such as 2026-12-14.");
  const [list, product] = await Promise.all([
    prisma.priceList.findUnique({ where: { id: input.priceListId }, select: { id: true, code: true, status: true } }),
    prisma.product.findUnique({ where: { id: input.productId }, select: { id: true, sapItemCode: true, itemName: true } }),
  ]);
  if (!list) return fail(404, "Price list not found.");
  if (list.status !== "ACTIVE") return fail(409, "This price list is inactive. Activate it before adding prices.");
  if (!product) return fail(404, "Product not found.");
  const leader = await leaderOf(prisma, list.id, product.id);
  if (leader) return fail(409, followerMessage(product.itemName, leader));
  return prisma.$transaction(async (tx) => {
    const clash = await openEntryFor(tx, list.id, product.id, product.sapItemCode, dayStart(from));
    if (clash) return fail(409, `${product.itemName} already has a price on this list (${clash.unitPrice.toString()}). Change that price instead of adding a second one.`);
    const row = await tx.priceListEntry.create({ data: { priceListId: list.id, productId: product.id, sapItemCodeSnapshot: product.sapItemCode, unitPrice: price.value, validFrom: dayStart(from), source: "MANUAL" }, select: { id: true } });
    await tx.auditEvent.create({ data: { actorId, action: "PRICE_LIST_ENTRY_ADDED", entityType: "PriceListEntry", entityId: row.id, afterData: { priceListId: list.id, priceListCode: list.code, sapItemCode: product.sapItemCode, unitPrice: price.value, validFrom: from } } });
    await syncLinkedPrices(tx, list.id, [product.id]);
    return { ok: true as const, id: row.id };
  });
}

/**
 * Changes one price. mode "fix": replaces the price in place (a typing
 * mistake). mode "change": the price really changed on `from`; the old price
 * ends the day before and stays on record.
 */
export async function changeSellingPrice(entryId: string, input: { unitPrice: string; mode: "fix" | "change"; from?: string }, actorId: string): Promise<Result<{ id: string }>> {
  const price = validateUnitPrice(input.unitPrice);
  if (!price.ok) return fail(400, price.message);
  const entry = await prisma.priceListEntry.findUnique({ where: { id: entryId }, select: { id: true, priceListId: true, productId: true, sapItemCodeSnapshot: true, unitPrice: true, validFrom: true, validTo: true, source: true, priceList: { select: { code: true, status: true } } } });
  if (!entry) return fail(404, "Price not found.");
  const leader = await leaderOf(prisma, entry.priceListId, entry.productId);
  if (leader) return fail(409, followerMessage(entry.sapItemCodeSnapshot, leader));
  if (normalizePrice(entry.unitPrice.toString()) === normalizePrice(price.value)) return fail(400, "That is already the price. Nothing to change.");
  if (input.mode === "fix") {
    return prisma.$transaction(async (tx) => {
      // A typed correction is a manual price from now on; what it replaced stays in the audit event below.
      await tx.priceListEntry.update({ where: { id: entryId }, data: { unitPrice: price.value, source: "MANUAL", provenance: { manualFix: true, replacedPrice: entry.unitPrice.toString(), replacedSource: entry.source } } });
      await tx.auditEvent.create({ data: { actorId, action: "PRICE_LIST_ENTRY_PRICE_UPDATED", entityType: "PriceListEntry", entityId: entryId, beforeData: { unitPrice: entry.unitPrice.toString(), sapItemCodeSnapshot: entry.sapItemCodeSnapshot, priceListId: entry.priceListId }, afterData: { unitPrice: price.value, sapItemCodeSnapshot: entry.sapItemCodeSnapshot, priceListId: entry.priceListId, mode: "FIX" } } });
      await syncLinkedPrices(tx, entry.priceListId, [entry.productId]);
      return { ok: true as const, id: entryId };
    });
  }
  const from = input.from ?? businessToday();
  if (!isRealDate(from)) return fail(400, "Use a date such as 2026-12-14.");
  if (entry.priceList.status !== "ACTIVE") return fail(409, "This price list is inactive.");
  if (dayStart(from).getTime() <= entry.validFrom.getTime()) return fail(400, `The new price must start after the old one started (${isoDay(entry.validFrom)}). To correct a mistake, choose "Fix a mistake".`);
  if (entry.validTo && dayStart(from).getTime() > entry.validTo.getTime()) return fail(409, "That price has already ended. Add a new price for the product instead.");
  return prisma.$transaction(async (tx) => {
    await tx.priceListEntry.update({ where: { id: entryId }, data: { validTo: dayEnd(dayBefore(from)) } });
    const created = await tx.priceListEntry.create({ data: { priceListId: entry.priceListId, productId: entry.productId, sapItemCodeSnapshot: entry.sapItemCodeSnapshot, unitPrice: price.value, validFrom: dayStart(from), validTo: entry.validTo, source: "MANUAL" }, select: { id: true } });
    await tx.auditEvent.create({ data: { actorId, action: "PRICE_LIST_ENTRY_PRICE_CHANGED", entityType: "PriceListEntry", entityId: created.id, beforeData: { entryId, unitPrice: entry.unitPrice.toString(), validFrom: isoDay(entry.validFrom) }, afterData: { unitPrice: price.value, validFrom: from, priceListId: entry.priceListId, priceListCode: entry.priceList.code, sapItemCodeSnapshot: entry.sapItemCodeSnapshot } } });
    await syncLinkedPrices(tx, entry.priceListId, [entry.productId]);
    return { ok: true as const, id: created.id };
  });
}

/** Milestone 66: the price of one product on a list from today: adds it, corrects one that started today, or replaces the older one. */
export async function setListPrice(priceListId: string, productId: string, unitPrice: string, actorId: string): Promise<Result<{ id: string }>> {
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { sapItemCode: true } });
  if (!product) return fail(404, "Product not found.");
  const from = businessToday();
  const open = await openEntryFor(prisma as unknown as TxClient, priceListId, productId, product.sapItemCode, dayStart(from));
  if (!open) return addSellingPrice({ priceListId, productId, unitPrice }, actorId);
  const startsLater = open.validFrom.getTime() > dayStart(from).getTime();
  if (startsLater) return fail(409, `A price of ${open.unitPrice.toString()} is already entered from ${isoDay(open.validFrom)}. Change it on the Prices page.`);
  return changeSellingPrice(open.id, { unitPrice, mode: open.validFrom.getTime() === dayStart(from).getTime() ? "fix" : "change" }, actorId);
}

/** Stops a price from `lastDay` (inclusive). The product then has no price on this list until a new one is added. */
export async function endSellingPrice(entryId: string, lastDay: string, actorId: string): Promise<Result> {
  if (!isRealDate(lastDay)) return fail(400, "Use a date such as 2026-12-14.");
  const entry = await prisma.priceListEntry.findUnique({ where: { id: entryId }, select: { id: true, productId: true, validFrom: true, validTo: true, unitPrice: true, sapItemCodeSnapshot: true, priceListId: true } });
  if (!entry) return fail(404, "Price not found.");
  const leader = await leaderOf(prisma, entry.priceListId, entry.productId);
  if (leader) return fail(409, followerMessage(entry.sapItemCodeSnapshot, leader));
  if (dayEnd(lastDay).getTime() < entry.validFrom.getTime()) return fail(400, `The last day cannot be before the price started (${isoDay(entry.validFrom)}).`);
  return prisma.$transaction(async (tx) => {
    await tx.priceListEntry.update({ where: { id: entryId }, data: { validTo: dayEnd(lastDay) } });
    await tx.auditEvent.create({ data: { actorId, action: "PRICE_LIST_ENTRY_ENDED", entityType: "PriceListEntry", entityId: entryId, beforeData: { validTo: entry.validTo ? isoDay(entry.validTo) : null, unitPrice: entry.unitPrice.toString() }, afterData: { validTo: lastDay, sapItemCodeSnapshot: entry.sapItemCodeSnapshot, priceListId: entry.priceListId } } });
    await syncLinkedPrices(tx, entry.priceListId, [entry.productId]);
    return { ok: true as const };
  });
}

/** Removes a price entered by mistake. Orders already made keep their own copy of the price. */
export async function deleteSellingPrice(entryId: string, reason: string, actorId: string): Promise<Result> {
  if (reason.trim().length < 3) return fail(400, "Give a short reason.");
  const entry = await prisma.priceListEntry.findUnique({ where: { id: entryId }, select: { id: true, productId: true, unitPrice: true, validFrom: true, validTo: true, sapItemCodeSnapshot: true, priceListId: true } });
  if (!entry) return fail(404, "Price not found.");
  const leader = await leaderOf(prisma, entry.priceListId, entry.productId);
  if (leader) return fail(409, followerMessage(entry.sapItemCodeSnapshot, leader));
  return prisma.$transaction(async (tx) => {
    await tx.priceListEntry.delete({ where: { id: entryId } });
    await tx.auditEvent.create({ data: { actorId, action: "PRICE_LIST_ENTRY_DELETED", entityType: "PriceListEntry", entityId: entryId, beforeData: { unitPrice: entry.unitPrice.toString(), validFrom: isoDay(entry.validFrom), validTo: entry.validTo ? isoDay(entry.validTo) : null, sapItemCodeSnapshot: entry.sapItemCodeSnapshot, priceListId: entry.priceListId }, afterData: { reason: reason.trim() } } });
    await syncLinkedPrices(tx, entry.priceListId, [entry.productId]);
    return { ok: true as const };
  });
}

// ---------------------------------------------------------------------------
// Buying costs
// ---------------------------------------------------------------------------

export const COST_CURRENCY = "USD";
export type BuyingRow = { productId: string; code: string; name: string; unit: string | null; unitCost: string | null; costUnit: string | null; effectiveFrom: string | null; enteredBy: string | null; history: number; unitProblem: boolean };
export type BuyingFilter = "all" | "missing";

export async function listBuyingCosts(args: { q?: string; filter?: BuyingFilter; page?: number }): Promise<{ rows: BuyingRow[]; total: number; page: number; pageSize: number; withCost: number; products: number }> {
  const page = Math.max(1, args.page ?? 1);
  const q = args.q?.trim();
  const searchWhere: Prisma.ProductWhereInput = q ? { OR: [{ itemName: { contains: q, mode: "insensitive" } }, { sapItemCode: { contains: q, mode: "insensitive" } }] } : {};
  // Same product catalogue as the Selling tab: every active, real product. "Sold before, no cost yet" narrows it to what needs a cost.
  const scope: Prisma.ProductWhereInput = q ? searchWhere : args.filter === "missing" ? { status: "ACTIVE", isDemo: false, orderLines: { some: {} }, costs: { none: { currency: COST_CURRENCY } } } : { status: "ACTIVE", isDemo: false };
  const where: Prisma.ProductWhereInput = args.filter === "missing" && q ? { AND: [searchWhere, { status: "ACTIVE", isDemo: false, costs: { none: { currency: COST_CURRENCY } } }] } : q ? { AND: [searchWhere, { status: "ACTIVE", isDemo: false }] } : scope;
  const [products, total, withCost, productCount] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: [{ itemName: "asc" }],
      skip: (page - 1) * PRICES_PAGE_SIZE,
      take: PRICES_PAGE_SIZE,
      select: {
        id: true,
        sapItemCode: true,
        itemName: true,
        unitOfMeasure: true,
        costs: { where: { currency: COST_CURRENCY }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], select: { unitCost: true, unitOfMeasure: true, effectiveFrom: true, enteredBy: { select: { name: true } } } },
      },
    }),
    prisma.product.count({ where }),
    prisma.product.count({ where: { status: "ACTIVE", isDemo: false, costs: { some: { currency: COST_CURRENCY } } } }),
    prisma.product.count({ where: { status: "ACTIVE", isDemo: false } }),
  ]);
  const today = businessToday();
  return {
    rows: products.map((p) => {
      // The cost in force today: newest effective date on or before today.
      const inForce = p.costs.find((c) => isoDay(c.effectiveFrom) <= today) ?? null;
      return {
        productId: p.id,
        code: p.sapItemCode,
        name: p.itemName,
        unit: p.unitOfMeasure,
        unitCost: inForce ? inForce.unitCost.toFixed(4) : null,
        costUnit: inForce?.unitOfMeasure ?? null,
        effectiveFrom: inForce ? isoDay(inForce.effectiveFrom) : null,
        enteredBy: inForce?.enteredBy.name ?? null,
        history: p.costs.length,
        unitProblem: false,
      };
    }),
    total,
    page,
    pageSize: PRICES_PAGE_SIZE,
    withCost,
    products: productCount,
  };
}

export async function getCostHistory(productId: string) {
  const rows = await prisma.productCost.findMany({
    where: { productId, currency: COST_CURRENCY },
    orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }],
    take: 50,
    select: { id: true, unitCost: true, unitOfMeasure: true, effectiveFrom: true, source: true, note: true, enteredAt: true, enteredBy: { select: { name: true } } },
  });
  return rows.map((r) => ({ id: r.id, unitCost: r.unitCost.toFixed(4), unit: r.unitOfMeasure, effectiveFrom: isoDay(r.effectiveFrom), source: r.source, note: r.note, enteredAt: r.enteredAt.toISOString(), enteredBy: r.enteredBy.name }));
}

/**
 * `setProductUnit`: the person adding the cost chose the unit on screen. When the product has NO unit yet, that unit is
 * saved on the product itself (once, never over an existing unit, audited) so every later cost, order and report uses it.
 * Imports pass `unit` without this flag: a reviewed file's unit tags the cost, it does not edit the catalogue.
 */
export async function addBuyingCost(input: { productId: string; unitCost: string; effectiveFrom?: string; note?: string; unitHint?: string; unit?: string; setProductUnit?: boolean }, actorId: string): Promise<Result<{ id: string }>> {
  const cost = validateUnitPrice(input.unitCost);
  if (!cost.ok) return fail(400, cost.message.replace("Price", "Cost").replace("price", "cost"));
  const from = input.effectiveFrom ?? businessToday();
  if (!isRealDate(from)) return fail(400, "Use a date such as 2026-12-14.");
  const product = await prisma.product.findUnique({ where: { id: input.productId }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } });
  if (!product) return fail(404, "Product not found.");
  // The product's own selling unit wins. Without one the cost is still saved
  // (it can be corrected later by adding a newer cost): the unit is read from
  // the sheet or product name when that says it clearly, else recorded as UNSET.
  const productUnit = product.unitOfMeasure?.trim().toUpperCase() || null;
  const inferred = productUnit ? null : (unitFromName(input.unitHint ?? "") ?? unitFromName(product.itemName));
  // A unit stated by the caller (a reviewed import file) beats a guess from the name, but never the product's own unit.
  const stated = !productUnit && input.unit ? input.unit.trim().toUpperCase().slice(0, 12) : null;
  const unitBeforeSet = productUnit ?? stated ?? inferred ?? "EA";
  const note = [input.note?.trim(), productUnit || stated ? null : inferred ? "Unit read from the item name; product has no selling unit yet." : "Product has no selling unit and the name does not say; recorded as EA (each)."].filter(Boolean).join(" ") || null;
  const setUnit = input.setProductUnit === true && !productUnit && stated !== null;
  return prisma.$transaction(async (tx) => {
    let unit = unitBeforeSet;
    let unitSetOnProduct = false;
    if (setUnit) {
      // Only while the product still has no unit: a unit set meanwhile (by an administrator or the SAP import) always wins.
      const set = await tx.product.updateMany({ where: { id: product.id, OR: [{ unitOfMeasure: null }, { unitOfMeasure: "" }] }, data: { unitOfMeasure: stated } });
      unitSetOnProduct = set.count === 1;
      if (!unitSetOnProduct) {
        const fresh = await tx.product.findUnique({ where: { id: product.id }, select: { unitOfMeasure: true } });
        unit = fresh?.unitOfMeasure?.trim().toUpperCase() || unitBeforeSet;
      } else {
        await tx.auditEvent.create({ data: { actorId, action: "PRODUCT_UNIT_SET", entityType: "Product", entityId: product.id, afterData: { sapItemCode: product.sapItemCode, unitOfMeasure: stated, via: "buying cost" } } });
      }
    }
    const row = await tx.productCost.create({ data: { productId: product.id, currency: COST_CURRENCY, unitCost: cost.value, unitOfMeasure: unit, effectiveFrom: dayStart(from), source: "MANUAL", note: note?.slice(0, 500) ?? null, enteredById: actorId }, select: { id: true } });
    await tx.auditEvent.create({ data: { actorId, action: "PRODUCT_COST_ADDED", entityType: "Product", entityId: product.id, afterData: { costId: row.id, currency: COST_CURRENCY, unitCost: cost.value, unitOfMeasure: unit, unitFromProduct: productUnit !== null, unitSetOnProduct, effectiveFrom: from } } });
    return { ok: true as const, id: row.id };
  });
}

/**
 * Sets the unit of a product that has none, from the Prices screen (either tab). It never changes an existing unit
 * (that stays an administrator job in the catalogue) and is audited. One unit per product, so selling prices, buying
 * costs, orders and trips all read the same one.
 */
export async function setProductUnit(input: { productId: string; unit: string }, actorId: string): Promise<Result<{ unit: string }>> {
  const unit = input.unit.trim().toUpperCase().slice(0, 12);
  if (!unit) return fail(400, "Choose a unit.");
  const product = await prisma.product.findUnique({ where: { id: input.productId }, select: { id: true, sapItemCode: true, unitOfMeasure: true } });
  if (!product) return fail(404, "Product not found.");
  const existing = product.unitOfMeasure?.trim().toUpperCase();
  if (existing) return existing === unit ? { ok: true as const, unit } : fail(409, `This product already has the unit ${existing}. An administrator can change it under Admin > Products.`);
  return prisma.$transaction(async (tx) => {
    const set = await tx.product.updateMany({ where: { id: product.id, OR: [{ unitOfMeasure: null }, { unitOfMeasure: "" }] }, data: { unitOfMeasure: unit } });
    if (set.count !== 1) return fail(409, "Someone set this product's unit just now. Refresh to see it.");
    await tx.auditEvent.create({ data: { actorId, action: "PRODUCT_UNIT_SET", entityType: "Product", entityId: product.id, afterData: { sapItemCode: product.sapItemCode, unitOfMeasure: unit, via: "prices screen" } } });
    return { ok: true as const, unit };
  });
}

// ---------------------------------------------------------------------------
// Price books (Milestone 31): reconcile, then apply in ONE transaction
// ---------------------------------------------------------------------------

export type SheetTarget = { kind: "SELLING"; priceListId: string } | { kind: "BUYING" };

/** One book row as the import screen shows it. Prices are the server's reading of the file, never the browser's. */
export type PlannedBookRow = {
  rowNumber: number;
  code: string | null;
  name: string;
  rawPrice: string;
  price: string | null;
  outcome: RowOutcome;
  confidence: Confidence | null;
  method: MatchMethod | null;
  product: CatalogueProduct | null;
  equivalents: CatalogueProduct[];
  suggestions: Suggestion[];
  reasons: string[];
  flags: string[];
  problem: string | null;
  unitOk: boolean | null;
  /** The price/cost in force today for `product` on this target, and where it came from. */
  current: { price: string; from: string; source: string | null } | null;
};

export type BookPlan = {
  fileName: string;
  sheetName: string;
  sha256: string;
  signature: BookLayout["signature"];
  ignoredColumns: BookLayout["ignoredColumns"];
  rows: PlannedBookRow[];
  summary: BookSummary;
};

async function loadCatalogue(): Promise<{ index: CatalogueIndex; aliases: Map<string, string>; legacyAliases: Map<string, string> }> {
  const [products, aliases] = await Promise.all([
    prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } }),
    prisma.priceSheetAlias.findMany({ select: { aliasKey: true, productId: true, confirmedAt: true } }),
  ]);
  return {
    index: indexCatalogue(products.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure }))),
    aliases: new Map(aliases.filter((a) => a.confirmedAt).map((a) => [a.aliasKey, a.productId])),
    legacyAliases: new Map(aliases.filter((a) => !a.confirmedAt).map((a) => [a.aliasKey, a.productId])),
  };
}

type Current = { price: string; from: string; source: string | null; entryId: string | null; validFrom: Date | null; unit: string | null };

async function currentFor(client: TxClient | typeof prisma, target: SheetTarget, productIds: readonly string[]): Promise<Map<string, Current>> {
  const out = new Map<string, Current>();
  if (productIds.length === 0) return out;
  const now = new Date();
  if (target.kind === "SELLING") {
    const rows = await client.priceListEntry.findMany({ where: { priceListId: target.priceListId, productId: { in: [...productIds] }, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gte: now } }] }, orderBy: { validFrom: "desc" }, select: { id: true, productId: true, unitPrice: true, validFrom: true, source: true } });
    for (const r of rows) if (r.productId && !out.has(r.productId)) out.set(r.productId, { price: r.unitPrice.toFixed(4), from: isoDay(r.validFrom), source: r.source, entryId: r.id, validFrom: r.validFrom, unit: null });
  } else {
    const today = businessToday();
    const rows = await client.productCost.findMany({ where: { productId: { in: [...productIds] }, currency: COST_CURRENCY, effectiveFrom: { lte: dayStart(today) } }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], select: { productId: true, unitCost: true, effectiveFrom: true, source: true, unitOfMeasure: true } });
    for (const r of rows) if (!out.has(r.productId)) out.set(r.productId, { price: r.unitCost.toFixed(4), from: isoDay(r.effectiveFrom), source: r.source, entryId: null, validFrom: r.effectiveFrom, unit: r.unitOfMeasure });
  }
  return out;
}

/**
 * Reconciles a book against the catalogue for one target. Nothing is saved.
 * A Buying Costs book is refused for a selling list and the Selling Prices
 * book for Buying costs: the two price sources can never be mixed.
 */
export async function planPriceBook(book: Extract<PriceBookFile, { ok: true }>, target: SheetTarget): Promise<Result<{ plan: BookPlan }>> {
  const wrong = wrongBookReason(book.layout, target.kind);
  if (wrong) return fail(409, wrong);
  if (target.kind === "SELLING") {
    const list = await prisma.priceList.findUnique({ where: { id: target.priceListId }, select: { status: true } });
    if (!list) return fail(404, "Price list not found.");
  }
  const { index, aliases, legacyAliases } = await loadCatalogue();
  // Each SAP item has its own buying cost: a cost is never copied to another item that merely has the same description.
  const rows = reconcileBook(book.rows, index, { codeIsSap: book.layout.codeIsSap, allowEquivalents: target.kind === "SELLING", aliases, legacyAliases });
  const followers = target.kind === "SELLING" ? await linkedFollowers(target.priceListId) : new Map<string, string>();
  for (const r of rows) {
    // A "Same price as" follower is priced through its leader, never directly.
    if (r.match && followers.size > 0) r.match = { ...r.match, equivalents: r.match.equivalents.filter((e) => !followers.has(e.id)) };
  }
  if (target.kind === "SELLING") {
    // Review flags only: the verified cost of the same product, if any.
    const ids = [...new Set(rows.flatMap((r) => (r.match?.product ? [r.match.product.id] : [])))];
    const costs = await currentFor(prisma, { kind: "BUYING" }, ids);
    crossCheckFlags(rows, new Map([...costs].map(([id, c]) => [id, c.price])));
  }
  const ids = [...new Set(rows.flatMap((r) => (r.match?.product ? [r.match.product.id] : [])))];
  const current = await currentFor(prisma, target, [...new Set([...ids, ...ids.flatMap((id) => followers.get(id) ?? [])])]);
  const directPrice = new Map(rows.flatMap((r) => (r.outcome === "APPLY" && r.match?.product && r.price ? [[r.match.product.id, r.price] as const] : [])));
  const planned: PlannedBookRow[] = rows.map((r) => {
    const productId = r.match?.product?.id ?? null;
    const now = productId ? (current.get(productId) ?? null) : null;
    const reasons = [...(r.match?.reasons ?? [])];
    if (now?.source === "MANUAL" && r.price && now.price !== r.price) reasons.push(`replaces a manually entered ${target.kind === "SELLING" ? "price" : "cost"} (${now.price})`);
    const leaderId = productId ? followers.get(productId) : undefined;
    // M63: a file with SAP codes prices each product by its own code. A follower keeps its link while its leader ends up
    // at the same price; when the prices differ the file wins and saving removes the link.
    const ownPrice = leaderId !== undefined && book.layout.codeIsSap && r.outcome === "APPLY" && r.price !== null;
    const withLeader = ownPrice && normalizePrice(directPrice.get(leaderId) ?? current.get(leaderId)?.price ?? "0") === normalizePrice(r.price!);
    if (ownPrice && !withLeader) reasons.push("it follows another product's price now; SAP prices it separately, so saving removes that link");
    else if (leaderId !== undefined && !withLeader) reasons.push("this product follows another product's price on this list; remove the link to price it directly");
    return {
      rowNumber: r.rowNumber,
      code: r.code,
      name: r.name,
      rawPrice: r.rawPrice,
      price: r.price,
      outcome: withLeader ? "DUPLICATE" : leaderId !== undefined && r.outcome === "APPLY" && !ownPrice ? "CONFIRM" : r.outcome,
      confidence: r.match?.confidence ?? null,
      method: r.match?.method ?? null,
      product: r.match?.product ?? null,
      equivalents: r.match?.equivalents ?? [],
      suggestions: r.match?.suggestions ?? [],
      reasons,
      flags: r.flags,
      problem: withLeader ? "it follows a product that gets this same price, so it changes with it" : r.problem,
      unitOk: r.match?.unit ? r.match.unit.ok : null,
      current: now ? { price: now.price, from: now.from, source: now.source } : null,
    };
  });
  const summary = summariseBook(rows);
  return { ok: true, plan: { fileName: book.fileName, sheetName: book.sheetName, sha256: book.sha256, signature: book.layout.signature, ignoredColumns: book.layout.ignoredColumns, rows: planned, summary } };
}

/**
 * A person's decision for one book row: the product it prices, or null to
 * leave the row out. Rows the engine matched with HIGH confidence need no
 * decision; every other row is written only when a person decided it.
 */
export type BookDecision = { rowNumber: number; productId: string | null };

export type BookApplyOutcome = { rowNumber: number; name: string; productCode: string | null; status: "CREATED" | "CHANGED" | "UNCHANGED" | "SKIPPED"; message?: string };

export type BookApplyResult = { outcomes: BookApplyOutcome[]; created: number; changed: number; unchanged: number; skipped: number; batchId: string | null };

type Write = { rowNumber: number; name: string; productId: string; productCode: string; productUnit: string | null; price: string; provenance: Record<string, unknown> };

/** A write is refused (and the whole import rolled back) for this reason. */
class RowRefused extends Error {
  constructor(public rowNumber: number, message: string) {
    super(message);
  }
}

/** Fits a 60 s serverless request (see app/api/prices/sheet/apply/route.ts). A full book is a few hundred rows: seconds, not minutes. */
export const PRICE_BOOK_TX_TIMEOUT_MS = 55_000;

/**
 * Applies a book. The file is re-read and re-reconciled here, so every price
 * written is the book's own value for that row (the browser only sends which
 * product a person chose for rows that needed a decision). All rows commit in
 * ONE transaction: any refused row rolls the whole import back and is reported,
 * so a failed import never leaves half a price book behind. Re-applying the
 * same book changes nothing (unchanged prices are left alone).
 */
export async function applyPriceBook(
  args: { book: Extract<PriceBookFile, { ok: true }>; target: SheetTarget; effectiveFrom?: string; decisions: readonly BookDecision[]; saveAliases: boolean; via: "SCREEN" | "SCRIPT"; timeoutMs?: number },
  actorId: string,
): Promise<Result<BookApplyResult>> {
  const from = args.effectiveFrom ?? businessToday();
  if (!isRealDate(from)) return fail(400, "Use a date such as 2026-12-14.");
  const planned = await planPriceBook(args.book, args.target);
  if (!planned.ok) return planned;
  const { plan } = planned;
  const byRow = new Map(plan.rows.map((r) => [r.rowNumber, r]));
  const decided = new Map<number, string | null>();
  for (const d of args.decisions) {
    const row = byRow.get(d.rowNumber);
    if (!row) return fail(400, `Row ${d.rowNumber} is not a data row of this file.`);
    if (d.productId !== null && (row.outcome === "INVALID" || row.outcome === "DUPLICATE" || row.price === null)) return fail(400, `Row ${d.rowNumber} (${row.name}) has no usable price (${row.problem ?? row.outcome.toLowerCase()}); it cannot be saved.`);
    if (decided.has(d.rowNumber)) return fail(400, `Row ${d.rowNumber} was decided twice.`);
    decided.set(d.rowNumber, d.productId);
  }
  const chosenIds = [...new Set([...decided.values()].filter((v): v is string => v !== null))];
  const chosen = new Map((await prisma.product.findMany({ where: { id: { in: chosenIds }, status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } })).map((p) => [p.id, p]));
  for (const id of chosenIds) if (!chosen.has(id)) return fail(400, "A chosen product is not an active catalogue product. Refresh and choose again.");

  const stamp = { book: args.target.kind, fileName: args.book.fileName.slice(0, 200), sha256: args.book.sha256, sheet: args.book.sheetName, effectiveFrom: from, via: args.via, actorId, importedAt: new Date().toISOString() };
  const writes: Write[] = [];
  const outcomes: BookApplyOutcome[] = [];
  for (const r of plan.rows) {
    const decision = decided.has(r.rowNumber) ? decided.get(r.rowNumber)! : undefined;
    if (decision === null) {
      outcomes.push({ rowNumber: r.rowNumber, name: r.name, productCode: r.product?.code ?? null, status: "SKIPPED", message: "left out by a person" });
      continue;
    }
    const base = { ...stamp, row: r.rowNumber, sourceCode: r.code, sourceDescription: r.name, sourcePrice: r.rawPrice, importedPrice: r.price, engineOutcome: r.outcome, engineConfidence: r.confidence, method: r.method, reasons: r.reasons.slice(0, 10) };
    if (decision !== undefined) {
      const p = chosen.get(decision)!;
      writes.push({ rowNumber: r.rowNumber, name: r.name, productId: p.id, productCode: p.sapItemCode, productUnit: p.unitOfMeasure, price: r.price!, provenance: { ...base, decidedBy: "PERSON", matchedProductCode: r.product?.code ?? null, confirmedProductCode: p.sapItemCode } });
      continue;
    }
    if (r.outcome !== "APPLY" || !r.product || !r.price) {
      if (r.outcome !== "INVALID" && r.outcome !== "DUPLICATE") outcomes.push({ rowNumber: r.rowNumber, name: r.name, productCode: r.product?.code ?? null, status: "SKIPPED", message: r.outcome === "CONFIRM" ? "needs a person's confirmation" : r.outcome === "CONFLICT" ? "conflicting rows; a person must resolve" : "no safe product" });
      continue;
    }
    writes.push({ rowNumber: r.rowNumber, name: r.name, productId: r.product.id, productCode: r.product.code, productUnit: r.product.unit, price: r.price, provenance: { ...base, decidedBy: "ENGINE" } });
    for (const e of r.equivalents) writes.push({ rowNumber: r.rowNumber, name: `${r.name} (same product: ${e.name})`, productId: e.id, productCode: e.code, productUnit: e.unit, price: r.price, provenance: { ...base, decidedBy: "ENGINE", equivalentOf: r.product.code } });
  }
  // A product a row reaches only as a catalogue duplicate ("same product") is dropped from that row when another row
  // sets it directly: a person's choice, or another row's own match, wins over an automatic copy.
  const directIds = new Set(writes.filter((w) => !w.provenance.equivalentOf).map((w) => w.productId));
  for (let i = writes.length - 1; i >= 0; i -= 1) if (writes[i].provenance.equivalentOf && directIds.has(writes[i].productId)) writes.splice(i, 1);
  const seen = new Map<string, Write>();
  for (const w of writes) {
    const first = seen.get(w.productId);
    if (first) return fail(400, `Rows ${first.rowNumber} and ${w.rowNumber} would both set ${w.productCode}. Leave one of them out.`);
    seen.set(w.productId, w);
  }
  if (writes.length === 0) return fail(400, "Nothing to save: no row is matched with high confidence or confirmed by a person.");

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        let batchId: string | null = null;
        let listCode: string | null = null;
        if (args.target.kind === "SELLING") {
          const list = await tx.priceList.findUnique({ where: { id: args.target.priceListId }, select: { code: true, status: true } });
          if (!list) throw new RowRefused(0, "Price list not found.");
          if (list.status !== "ACTIVE") throw new RowRefused(0, "This price list is inactive.");
          listCode = list.code;
          const followers = await linkedFollowers(args.target.priceListId);
          const unlink = writes.filter((w) => followers.has(w.productId));
          for (const w of unlink) if (!args.book.layout.codeIsSap || w.provenance.decidedBy !== "ENGINE") throw new RowRefused(w.rowNumber, `${w.productCode} follows another product's price on this list; remove that link first or leave this row out.`);
          if (unlink.length > 0) {
            await tx.priceLink.deleteMany({ where: { priceListId: args.target.priceListId, productId: { in: unlink.map((w) => w.productId) } } });
            await tx.auditEvent.createMany({ data: unlink.map((w) => ({ actorId, action: "PRICE_LINK_REMOVED", entityType: "Product", entityId: w.productId, beforeData: { priceListCode: listCode, product: w.productCode, leaderProductId: followers.get(w.productId)! }, afterData: { reason: "priced by its own SAP code", fileName: stamp.fileName, row: w.rowNumber } })) });
          }
        } else {
          for (const w of writes) if (!w.productUnit?.trim()) throw new RowRefused(w.rowNumber, `${w.productCode} has no unit of measure; set it before loading its cost.`);
          const batch = await tx.productCostImportBatch.create({
            data: {
              originalFileName: args.book.fileName.slice(0, 255),
              rowCount: plan.rows.length,
              importedCount: writes.length,
              skippedCount: plan.rows.length - new Set(writes.map((w) => w.rowNumber)).size,
              columnMapping: { code: args.book.layout.codeColumn !== null ? args.book.layout.headers[args.book.layout.codeColumn] : null, description: args.book.layout.headers[args.book.layout.nameColumn], cost: args.book.layout.headers[args.book.layout.priceColumn], sha256: args.book.sha256, sheet: args.book.sheetName },
              rowErrors: plan.rows.filter((r) => r.outcome !== "APPLY").slice(0, 2000).map((r) => ({ row: r.rowNumber, outcome: r.outcome, message: r.problem ?? r.reasons[0] ?? null })) as unknown as Prisma.InputJsonValue,
              importedById: actorId,
            },
            select: { id: true },
          });
          batchId = batch.id;
        }
        // A fixed, small number of queries whatever the book's size: the database may be far away (Harare -> Neon us-east-2).
        const statuses = args.target.kind === "SELLING" ? await putSellingPrices(tx, { priceListId: args.target.priceListId, listCode: listCode!, writes, from, actorId }) : await putBuyingCosts(tx, { writes, from, actorId, batchId: batchId! });
        const done: BookApplyOutcome[] = writes.map((w, i) => ({ rowNumber: w.rowNumber, name: w.name, productCode: w.productCode, status: statuses[i] }));
        if (args.target.kind === "SELLING") await syncLinkedPrices(tx, args.target.priceListId, writes.map((w) => w.productId));
        if (args.saveAliases) {
          // Only names a person confirmed are remembered; engine matches are found again by the engine.
          for (const w of writes) if ((w.provenance.decidedBy as string) === "PERSON") await rememberAlias(tx, w.name, w.productId, actorId);
        }
        const count = (s: BookApplyOutcome["status"]) => done.filter((o) => o.status === s).length;
        await tx.auditEvent.create({
          data: {
            actorId,
            action: "PRICE_BOOK_APPLIED",
            entityType: args.target.kind === "SELLING" ? "PriceList" : "ProductCostImportBatch",
            entityId: args.target.kind === "SELLING" ? args.target.priceListId : batchId!,
            afterData: { ...stamp, target: args.target.kind, priceListCode: listCode, rows: plan.rows.length, written: writes.length, created: count("CREATED"), changed: count("CHANGED"), unchanged: count("UNCHANGED"), engine: plan.summary as unknown as Prisma.InputJsonValue, personDecisions: [...decided.values()].filter((v) => v !== null).length },
          },
        });
        return { done, batchId };
      },
      { maxWait: 20_000, timeout: args.timeoutMs ?? PRICE_BOOK_TX_TIMEOUT_MS },
    );
    const all = [...result.done, ...outcomes].sort((a, b) => a.rowNumber - b.rowNumber);
    const count = (s: BookApplyOutcome["status"]) => all.filter((o) => o.status === s).length;
    return { ok: true, outcomes: all, created: count("CREATED"), changed: count("CHANGED"), unchanged: count("UNCHANGED"), skipped: count("SKIPPED"), batchId: result.batchId };
  } catch (error) {
    if (error instanceof RowRefused) return fail(409, `Nothing was saved. ${error.rowNumber ? `Row ${error.rowNumber}: ` : ""}${error.message}`);
    console.error("[prices] price book apply failed", error instanceof Error ? error.message : "unknown error");
    return fail(500, "Nothing was saved: the import was rolled back. Try again; if it keeps failing, check the server log.");
  }
}

/**
 * Selling prices for all rows of a book on one list, in a fixed number of
 * queries: one read of the existing entries, then one update to end the
 * replaced prices, one insert for the new ones and one insert for the audit
 * (plus one update per same-day correction, which only happens when a book is
 * re-loaded on the same day with a changed price). Returns one status per write.
 */
async function putSellingPrices(tx: TxClient, a: { priceListId: string; listCode: string; writes: readonly Write[]; from: string; actorId: string }): Promise<BookApplyOutcome["status"][]> {
  const start = dayStart(a.from);
  const now = new Date();
  const existing = await tx.priceListEntry.findMany({
    where: { priceListId: a.priceListId, OR: [{ productId: { in: a.writes.map((w) => w.productId) } }, { sapItemCodeSnapshot: { in: a.writes.map((w) => w.productCode) } }] },
    orderBy: { validFrom: "desc" },
    select: { id: true, productId: true, sapItemCodeSnapshot: true, unitPrice: true, validFrom: true, validTo: true },
  });
  const statuses: BookApplyOutcome["status"][] = [];
  const toEnd: string[] = [];
  const fixes: { id: string; write: Write; before: string }[] = [];
  const creates: { write: Write; replaced: (typeof existing)[number] | null }[] = [];
  for (const w of a.writes) {
    const mine = existing.filter((e) => e.productId === w.productId || e.sapItemCodeSnapshot === w.productCode);
    const inForce = mine.find((e) => e.validFrom <= now && (e.validTo === null || e.validTo >= now));
    if (inForce && normalizePrice(inForce.unitPrice.toFixed(4)) === normalizePrice(w.price)) {
      statuses.push("UNCHANGED");
      continue;
    }
    // Nothing may start after the new price for this product: a future-dated price would be silently overtaken.
    const later = mine.find((e) => e.validFrom > start);
    if (later) throw new RowRefused(w.rowNumber, `${w.productCode} already has a price starting ${isoDay(later.validFrom)}, after ${a.from}. Choose a later "apply from" date or remove that price.`);
    const open = mine.find((e) => e.validTo === null || e.validTo >= start) ?? null;
    if (open && open.validFrom.getTime() >= start.getTime()) {
      // Same start day: corrected in place, audited with before/after.
      fixes.push({ id: open.id, write: w, before: open.unitPrice.toString() });
      statuses.push("CHANGED");
      continue;
    }
    if (open) toEnd.push(open.id);
    creates.push({ write: w, replaced: open });
    statuses.push(open ? "CHANGED" : "CREATED");
  }
  if (toEnd.length > 0) await tx.priceListEntry.updateMany({ where: { id: { in: toEnd } }, data: { validTo: dayEnd(dayBefore(a.from)) } });
  for (const f of fixes) await tx.priceListEntry.update({ where: { id: f.id }, data: { unitPrice: f.write.price, source: "PRICE_BOOK", provenance: f.write.provenance as Prisma.InputJsonValue } });
  const created = creates.length
    ? await tx.priceListEntry.createManyAndReturn({
        data: creates.map(({ write: w, replaced }) => ({ priceListId: a.priceListId, productId: w.productId, sapItemCodeSnapshot: w.productCode, unitPrice: w.price, validFrom: start, validTo: replaced?.validTo ?? null, source: "PRICE_BOOK" as const, provenance: w.provenance as Prisma.InputJsonValue })),
        select: { id: true, productId: true },
      })
    : [];
  const idFor = new Map(created.map((c) => [c.productId, c.id]));
  const audits = [
    ...fixes.map((f) => ({ actorId: a.actorId, action: "PRICE_LIST_ENTRY_PRICE_UPDATED", entityType: "PriceListEntry", entityId: f.id, beforeData: { unitPrice: f.before }, afterData: { unitPrice: f.write.price, priceListCode: a.listCode, sapItemCode: f.write.productCode, mode: "PRICE_BOOK_SAME_DAY", row: f.write.rowNumber } })),
    ...creates.map(({ write: w, replaced }) => ({
      actorId: a.actorId,
      action: replaced ? "PRICE_LIST_ENTRY_PRICE_CHANGED" : "PRICE_LIST_ENTRY_ADDED",
      entityType: "PriceListEntry",
      entityId: idFor.get(w.productId) ?? w.productId,
      beforeData: replaced ? { entryId: replaced.id, unitPrice: replaced.unitPrice.toString(), validFrom: isoDay(replaced.validFrom) } : undefined,
      afterData: { priceListId: a.priceListId, priceListCode: a.listCode, sapItemCode: w.productCode, unitPrice: w.price, validFrom: a.from, source: "PRICE_BOOK", row: w.rowNumber },
    })),
  ];
  if (audits.length > 0) await tx.auditEvent.createMany({ data: audits });
  return statuses;
}

/** Buying costs for all rows of a book: append-only, in each product's own unit, in a fixed number of queries. */
async function putBuyingCosts(tx: TxClient, a: { writes: readonly Write[]; from: string; actorId: string; batchId: string }): Promise<BookApplyOutcome["status"][]> {
  const current = await currentFor(tx, { kind: "BUYING" }, a.writes.map((w) => w.productId));
  const statuses: BookApplyOutcome["status"][] = [];
  const creates: { write: Write; unit: string; had: boolean }[] = [];
  for (const w of a.writes) {
    const unit = w.productUnit!.trim().toUpperCase();
    const now = current.get(w.productId) ?? null;
    if (now && normalizePrice(now.price) === normalizePrice(w.price) && (now.unit ?? "").toUpperCase() === unit) {
      statuses.push("UNCHANGED");
      continue;
    }
    creates.push({ write: w, unit, had: now !== null });
    statuses.push(now ? "CHANGED" : "CREATED");
  }
  if (creates.length === 0) return statuses;
  const rows = await tx.productCost.createManyAndReturn({
    data: creates.map(({ write: w, unit }) => ({ productId: w.productId, currency: COST_CURRENCY, unitCost: w.price, unitOfMeasure: unit, effectiveFrom: dayStart(a.from), source: "IMPORT" as const, importBatchId: a.batchId, note: `Buying Costs book row ${w.rowNumber}`, provenance: w.provenance as Prisma.InputJsonValue, enteredById: a.actorId })),
    select: { id: true, productId: true },
  });
  const idFor = new Map(rows.map((r) => [r.productId, r.id]));
  await tx.auditEvent.createMany({ data: creates.map(({ write: w, unit }) => ({ actorId: a.actorId, action: "PRODUCT_COST_ADDED", entityType: "Product", entityId: w.productId, afterData: { costId: idFor.get(w.productId) ?? null, currency: COST_CURRENCY, unitCost: w.price, unitOfMeasure: unit, effectiveFrom: a.from, source: "PRICE_BOOK", row: w.rowNumber, batchId: a.batchId } })) });
  return statuses;
}

/** Products that follow another product's price on this list ("Same price as"): a book never prices them directly. */
/** follower product id -> the product whose price it follows */
async function linkedFollowers(priceListId: string): Promise<Map<string, string>> {
  const links = await prisma.priceLink.findMany({ where: { priceListId }, select: { productId: true, leaderProductId: true } });
  return new Map(links.map((l) => [l.productId, l.leaderProductId]));
}

async function rememberAlias(tx: TxClient, sheetName: string, productId: string, actorId: string): Promise<void> {
  const key = aliasKey(sheetName);
  if (!key) return;
  const confirmedAt = new Date();
  await tx.priceSheetAlias.upsert({ where: { aliasKey: key }, update: { productId, sheetName: sheetName.slice(0, 200), confirmedAt }, create: { aliasKey: key, sheetName: sheetName.slice(0, 200), productId, createdById: actorId, confirmedAt } });
}

/** Candidate products for one sheet name (used when a person asks for more suggestions). */
export async function suggestFor(name: string): Promise<Candidate[]> {
  const products = await prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } });
  return rankCandidates(buildProductIndex(products.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure }))), name, 8);
}

// ---------------------------------------------------------------------------
// Compatibility for the one-off setup scripts (scripts/reset-selling-prices.ts)
// ---------------------------------------------------------------------------

export type PlannedRow = { rowNumber: number; name: string; code: string | null; price: string; status: MatchStatus; productId: string | null; product: { id: string; code: string; name: string; unit: string | null } | null; candidates: Candidate[]; reason: string | null; current: { price: string; from: string } | null; alsoProducts: { id: string; code: string; name: string; unit: string | null }[] };

/**
 * The old plan shape, now produced by the Milestone 31 engine: only HIGH
 * matches are MATCHED; everything a person must confirm is SUGGESTED or
 * CHOOSE. `rows` are a GENERIC sheet's rows (name + price), so no SAP code is used.
 */
export async function planSheet(rows: readonly SheetRow[], target: SheetTarget): Promise<{ rows: PlannedRow[]; counts: Record<MatchStatus, number> }> {
  const { index, aliases, legacyAliases } = await loadCatalogue();
  const bookRows: BookRow[] = rows.map((r) => ({ rowNumber: r.rowNumber, code: r.code, name: r.name, rawPrice: r.price, price: normalizePrice(r.price), status: "VALID", problem: null, rounded: false }));
  const reconciled = reconcileBook(bookRows, index, { codeIsSap: false, allowEquivalents: target.kind === "SELLING", aliases, legacyAliases });
  const planned: PlannedRow[] = reconciled.map((r) => {
    const m = r.match;
    const status: MatchStatus = r.outcome === "APPLY" ? "MATCHED" : r.outcome === "CONFIRM" && m?.product ? "SUGGESTED" : "CHOOSE";
    const candidates: Candidate[] = [...(m?.product ? [{ productId: m.product.id, code: m.product.code, name: m.product.name, unit: m.product.unit, score: 1 }] : []), ...(m?.suggestions ?? []).filter((s) => s.productId !== m?.product?.id).map((s) => ({ productId: s.productId, code: s.code, name: s.name, unit: s.unit, score: 0.5 }))];
    return { rowNumber: r.rowNumber, name: r.name, code: r.code, price: r.price!, status, productId: status === "CHOOSE" ? null : (m?.product?.id ?? null), product: status === "CHOOSE" ? null : (m?.product ?? null), candidates, reason: m?.reasons.join("; ") ?? null, current: null, alsoProducts: status === "MATCHED" ? (m?.equivalents ?? []) : [] };
  });
  const counts: Record<MatchStatus, number> = { MATCHED: 0, SUGGESTED: 0, CHOOSE: 0 };
  for (const p of planned) counts[p.status] += 1;
  return { rows: planned, counts };
}
