import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { currentBusinessDateInHarare } from "@/lib/reporting/customer-recency";
import { normalizePrice, pickShownEntry, sellingStateOf, validateUnitPrice, type SellingState } from "@/lib/pricing/price-core";
import { aliasKey, buildProductIndex, matchSheetName, rankCandidates, sameMeaningExtras, unitFromName, type Candidate, type MatchProduct, type MatchStatus, type ProductIndex, type SheetMatch } from "@/lib/pricing/sheet-match-core";
import type { SheetRow } from "@/lib/pricing/sheet-match-core";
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
    const row = await tx.priceListEntry.create({ data: { priceListId: list.id, productId: product.id, sapItemCodeSnapshot: product.sapItemCode, unitPrice: price.value, validFrom: dayStart(from) }, select: { id: true } });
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
  const entry = await prisma.priceListEntry.findUnique({ where: { id: entryId }, select: { id: true, priceListId: true, productId: true, sapItemCodeSnapshot: true, unitPrice: true, validFrom: true, validTo: true, priceList: { select: { code: true, status: true } } } });
  if (!entry) return fail(404, "Price not found.");
  const leader = await leaderOf(prisma, entry.priceListId, entry.productId);
  if (leader) return fail(409, followerMessage(entry.sapItemCodeSnapshot, leader));
  if (normalizePrice(entry.unitPrice.toString()) === normalizePrice(price.value)) return fail(400, "That is already the price. Nothing to change.");
  if (input.mode === "fix") {
    return prisma.$transaction(async (tx) => {
      await tx.priceListEntry.update({ where: { id: entryId }, data: { unitPrice: price.value } });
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
    const created = await tx.priceListEntry.create({ data: { priceListId: entry.priceListId, productId: entry.productId, sapItemCodeSnapshot: entry.sapItemCodeSnapshot, unitPrice: price.value, validFrom: dayStart(from), validTo: entry.validTo }, select: { id: true } });
    await tx.auditEvent.create({ data: { actorId, action: "PRICE_LIST_ENTRY_PRICE_CHANGED", entityType: "PriceListEntry", entityId: created.id, beforeData: { entryId, unitPrice: entry.unitPrice.toString(), validFrom: isoDay(entry.validFrom) }, afterData: { unitPrice: price.value, validFrom: from, priceListId: entry.priceListId, priceListCode: entry.priceList.code, sapItemCodeSnapshot: entry.sapItemCodeSnapshot } } });
    await syncLinkedPrices(tx, entry.priceListId, [entry.productId]);
    return { ok: true as const, id: created.id };
  });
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
// Price sheets: match, then apply
// ---------------------------------------------------------------------------

export type SheetTarget = { kind: "SELLING"; priceListId: string } | { kind: "BUYING" };

export type PlannedRow = {
  rowNumber: number;
  name: string;
  code: string | null;
  price: string;
  status: MatchStatus;
  productId: string | null;
  /** The product `productId` points to (for display). */
  product: { id: string; code: string; name: string; unit: string | null } | null;
  candidates: Candidate[];
  reason: string | null;
  /** What applying this row would do, when a product is chosen. */
  current: { price: string; from: string } | null;
  /** Other products whose description means the same thing: they get this row's price too. */
  alsoProducts: { id: string; code: string; name: string; unit: string | null }[];
};

async function loadIndex(): Promise<{ index: ProductIndex; aliases: Map<string, string> }> {
  const [products, aliases] = await Promise.all([
    prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } }),
    prisma.priceSheetAlias.findMany({ select: { aliasKey: true, productId: true } }),
  ]);
  return { index: buildProductIndex(products.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure }))), aliases: new Map(aliases.map((a) => [a.aliasKey, a.productId])) };
}

async function currentPrices(target: SheetTarget, productIds: string[]): Promise<Map<string, { price: string; from: string }>> {
  const out = new Map<string, { price: string; from: string }>();
  if (productIds.length === 0) return out;
  const now = new Date();
  if (target.kind === "SELLING") {
    const rows = await prisma.priceListEntry.findMany({ where: { priceListId: target.priceListId, productId: { in: productIds }, validFrom: { lte: now }, OR: [{ validTo: null }, { validTo: { gte: now } }] }, orderBy: { validFrom: "desc" }, select: { productId: true, unitPrice: true, validFrom: true } });
    for (const r of rows) if (r.productId && !out.has(r.productId)) out.set(r.productId, { price: r.unitPrice.toString(), from: isoDay(r.validFrom) });
  } else {
    const today = businessToday();
    const rows = await prisma.productCost.findMany({ where: { productId: { in: productIds }, currency: COST_CURRENCY, effectiveFrom: { lte: dayStart(today) } }, orderBy: [{ effectiveFrom: "desc" }, { enteredAt: "desc" }], select: { productId: true, unitCost: true, effectiveFrom: true } });
    for (const r of rows) if (!out.has(r.productId)) out.set(r.productId, { price: r.unitCost.toString(), from: isoDay(r.effectiveFrom) });
  }
  return out;
}

export async function planSheet(rows: readonly SheetRow[], target: SheetTarget): Promise<{ rows: PlannedRow[]; counts: Record<MatchStatus, number> }> {
  const { index, aliases } = await loadIndex();
  const matches: SheetMatch[] = rows.map((r) => matchSheetName(index, aliases, r.name));
  const matchedIds = [...new Set(matches.map((m) => m.productId).filter((id): id is string => id !== null))];
  const [current, products] = await Promise.all([
    currentPrices(target, matchedIds),
    prisma.product.findMany({ where: { id: { in: matchedIds } }, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true } }),
  ]);
  const productById = new Map(products.map((p) => [p.id, { id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure }]));
  const followers = target.kind === "SELLING" ? await linkedFollowers(target.priceListId) : new Set<string>();
  const extras = sameMeaningExtras(index, rows.map((r, i) => ({ name: r.name, productId: matches[i].productId })));
  const planned: PlannedRow[] = rows.map((r, i) => ({ rowNumber: r.rowNumber, name: r.name, code: r.code, price: r.price, status: matches[i].status, productId: matches[i].productId, product: matches[i].productId ? (productById.get(matches[i].productId!) ?? null) : null, candidates: matches[i].candidates, reason: matches[i].reason, current: matches[i].productId ? (current.get(matches[i].productId!) ?? null) : null, alsoProducts: extras[i].filter((p) => !followers.has(p.id)).map((p) => ({ id: p.id, code: p.code, name: p.name, unit: p.unit })) }));
  const counts: Record<MatchStatus, number> = { MATCHED: 0, SUGGESTED: 0, CHOOSE: 0 };
  for (const p of planned) counts[p.status] += 1;
  return { rows: planned, counts };
}

export type ApplyRow = { name: string; price: string; productId: string };

/** Products that follow another product's price on this list ("Same price as"): a sheet never prices them directly. */
async function linkedFollowers(priceListId: string): Promise<Set<string>> {
  const links = await prisma.priceLink.findMany({ where: { priceListId }, select: { productId: true } });
  return new Set(links.map((l) => l.productId));
}
export type ApplyOutcome = { name: string; status: "CREATED" | "CHANGED" | "UNCHANGED" | "FAILED"; message?: string };

/**
 * Applies the rows a person confirmed. Every row is its own small
 * transaction, so one bad row never blocks the rest, and each outcome is
 * reported. A confirmed name is remembered (alias) for the next sheet.
 */
export async function applySheet(args: { target: SheetTarget; rows: readonly ApplyRow[]; effectiveFrom?: string; saveAliases: boolean }, actorId: string): Promise<Result<{ outcomes: ApplyOutcome[]; created: number; changed: number; unchanged: number; failed: number }>> {
  if (args.rows.length === 0) return fail(400, "Nothing to apply: match at least one row.");
  if (args.rows.length > 2000) return fail(400, "Too many rows in one go. Apply at most 2000.");
  const from = args.effectiveFrom ?? businessToday();
  if (!isRealDate(from)) return fail(400, "Use a date such as 2026-12-14.");
  const seen = new Set<string>();
  for (const r of args.rows) {
    if (seen.has(r.productId)) return fail(400, `Two sheet rows point to the same product (${r.name}). Match each product once.`);
    seen.add(r.productId);
  }
  if (args.target.kind === "SELLING") {
    const list = await prisma.priceList.findUnique({ where: { id: args.target.priceListId }, select: { status: true } });
    if (!list) return fail(404, "Price list not found.");
    if (list.status !== "ACTIVE") return fail(409, "This price list is inactive.");
  }
  // Same meaning, other product: worked out here from the confirmed rows, never taken from the browser.
  const { index } = await loadIndex();
  const followers = args.target.kind === "SELLING" ? await linkedFollowers(args.target.priceListId) : new Set<string>();
  const extraRows: (ApplyRow & { extraOf: string })[] = sameMeaningExtras(index, args.rows).flatMap((list, i) =>
    list.filter((p: MatchProduct) => !followers.has(p.id)).map((p) => ({ name: `${args.rows[i].name} → ${p.name} (${p.code})`, price: args.rows[i].price, productId: p.id, extraOf: args.rows[i].name })),
  );
  const allRows: (ApplyRow & { extraOf?: string })[] = [...args.rows, ...extraRows];
  const existing = await currentPrices(args.target, allRows.map((r) => r.productId));
  const outcomes: ApplyOutcome[] = [];
  for (const r of allRows) {
    try {
      const was = existing.get(r.productId);
      const valid = validateUnitPrice(r.price);
      if (!valid.ok) {
        outcomes.push({ name: r.name, status: "FAILED", message: valid.message });
        continue;
      }
      if (was && normalizePrice(was.price) === normalizePrice(valid.value)) {
        outcomes.push({ name: r.name, status: "UNCHANGED" });
      } else if (args.target.kind === "SELLING") {
        const entry = was ? await prisma.priceListEntry.findFirst({ where: { priceListId: args.target.priceListId, productId: r.productId, validFrom: { lte: new Date() }, OR: [{ validTo: null }, { validTo: { gte: new Date() } }] }, orderBy: { validFrom: "desc" }, select: { id: true, validFrom: true } }) : null;
        const result = entry
          ? dayStart(from).getTime() > entry.validFrom.getTime()
            ? await changeSellingPrice(entry.id, { unitPrice: valid.value, mode: "change", from }, actorId)
            : await changeSellingPrice(entry.id, { unitPrice: valid.value, mode: "fix" }, actorId)
          : await addSellingPrice({ priceListId: args.target.priceListId, productId: r.productId, unitPrice: valid.value, validFrom: from }, actorId);
        outcomes.push(result.ok ? { name: r.name, status: entry ? "CHANGED" : "CREATED" } : { name: r.name, status: "FAILED", message: result.message });
      } else {
        const result = await addBuyingCost({ productId: r.productId, unitCost: valid.value, effectiveFrom: from, note: "From price sheet.", unitHint: r.name }, actorId);
        outcomes.push(result.ok ? { name: r.name, status: was ? "CHANGED" : "CREATED" } : { name: r.name, status: "FAILED", message: result.message });
      }
      // A same-meaning product is found by meaning every time; only rows a person confirmed are remembered.
      if (args.saveAliases && !r.extraOf) await rememberAlias(r.name, r.productId, actorId);
    } catch (error) {
      console.error("[prices] sheet row failed", error instanceof Error ? error.message : "unknown error");
      outcomes.push({ name: r.name, status: "FAILED", message: "This row could not be saved." });
    }
  }
  const count = (s: ApplyOutcome["status"]) => outcomes.filter((o) => o.status === s).length;
  await prisma.auditEvent.create({ data: { actorId, action: "PRICE_SHEET_APPLIED", entityType: args.target.kind === "SELLING" ? "PriceList" : "ProductCost", entityId: args.target.kind === "SELLING" ? args.target.priceListId : "BUYING", afterData: { target: args.target.kind, effectiveFrom: from, created: count("CREATED"), changed: count("CHANGED"), unchanged: count("UNCHANGED"), failed: count("FAILED") } } });
  return { ok: true, outcomes, created: count("CREATED"), changed: count("CHANGED"), unchanged: count("UNCHANGED"), failed: count("FAILED") };
}

async function rememberAlias(sheetName: string, productId: string, actorId: string): Promise<void> {
  const key = aliasKey(sheetName);
  if (!key) return;
  await prisma.priceSheetAlias.upsert({ where: { aliasKey: key }, update: { productId, sheetName: sheetName.slice(0, 200) }, create: { aliasKey: key, sheetName: sheetName.slice(0, 200), productId, createdById: actorId } });
}

/** Candidate products for one sheet name (used when a person asks for more suggestions). */
export async function suggestFor(name: string): Promise<Candidate[]> {
  const { index } = await loadIndex();
  return rankCandidates(index, name, 8);
}
