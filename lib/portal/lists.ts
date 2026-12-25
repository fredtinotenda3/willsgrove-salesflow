import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { MAX_DRAFT_LINES } from "./core";
import { createDraft, ORDERABLE, pricesFor, sellUnit } from "./ordering";
import type { PortalPrincipal } from "./session";

/**
 * Milestone 55 -- saved lists ("our Monday order") and the products this customer orders most. Every function is
 * scoped to the signed-in login (lists) or its customer (history); another login's list is simply not found.
 */

type Fail = { ok: false; status: number; message: string };
const notFound: Fail = { ok: false, status: 404, message: "Not found." };
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
export const MAX_LISTS = 30;
const isOrderable = (p: { status: string; isDemo: boolean }) => p.status === "ACTIVE" && !p.isDemo;

function cleanName(raw: string): string | null {
  const name = (raw ?? "").replace(/\s+/g, " ").trim();
  return name.length >= 1 && name.length <= 60 ? name : null;
}

export type SavedListSummary = { id: string; name: string; lines: number; updatedAt: string };

export async function listSavedLists(p: PortalPrincipal): Promise<SavedListSummary[]> {
  const rows = await prisma.portalSavedList.findMany({
    where: { accountId: p.accountId },
    orderBy: { name: "asc" },
    select: { id: true, name: true, updatedAt: true, _count: { select: { lines: true } } },
  });
  return rows.map((r) => ({ id: r.id, name: r.name, lines: r._count.lines, updatedAt: r.updatedAt.toISOString() }));
}

export type SavedListView = { id: string; name: string; lines: { productId: string; name: string; unit: string; quantity: string; orderable: boolean }[] };

export async function getSavedList(p: PortalPrincipal, listId: string): Promise<SavedListView | null> {
  const l = await prisma.portalSavedList.findFirst({
    where: { id: listId, accountId: p.accountId },
    select: { id: true, name: true, lines: { orderBy: { position: "asc" }, select: { quantity: true, product: { select: { id: true, itemName: true, unitOfMeasure: true, category: true, status: true, isDemo: true } } } } },
  });
  if (!l) return null;
  return {
    id: l.id,
    name: l.name,
    lines: l.lines.map((x) => ({ productId: x.product.id, name: x.product.itemName, unit: sellUnit(x.product), quantity: D(x.quantity).toString(), orderable: isOrderable(x.product) })),
  };
}

/**
 * Saves a draft's lines as a list: a new list, or (replace: true) the lines of the list that already has that name.
 * Only the products and quantities are kept -- never a PO number, date or price.
 */
export async function saveDraftAsList(p: PortalPrincipal, draftId: string, rawName: string, replace: boolean): Promise<{ ok: true; id: string } | Fail> {
  const name = cleanName(rawName);
  if (!name) return { ok: false, status: 400, message: "Give the list a name of up to 60 characters." };
  const draft = await prisma.portalDraft.findFirst({ where: { id: draftId, accountId: p.accountId }, select: { lines: { orderBy: { position: "asc" }, select: { productId: true, quantity: true, unitCode: true } } } });
  if (!draft) return notFound;
  if (draft.lines.length === 0) return { ok: false, status: 400, message: "Add products before saving a list." };
  const lines = draft.lines.slice(0, MAX_DRAFT_LINES).map((l, i) => ({ productId: l.productId, quantity: l.quantity, position: i }));
  return prisma.$transaction(async (tx) => {
    const existing = await tx.portalSavedList.findUnique({ where: { accountId_name: { accountId: p.accountId, name } }, select: { id: true } });
    if (existing && !replace) return { ok: false as const, status: 409, message: `You already have a list called "${name}". Choose another name, or replace it.` };
    if (existing) {
      await tx.portalSavedListLine.deleteMany({ where: { listId: existing.id } });
      await tx.portalSavedList.update({ where: { id: existing.id }, data: { lines: { create: lines } } });
      return { ok: true as const, id: existing.id };
    }
    if ((await tx.portalSavedList.count({ where: { accountId: p.accountId } })) >= MAX_LISTS) return { ok: false as const, status: 409, message: `You can keep up to ${MAX_LISTS} lists. Delete one first.` };
    const created = await tx.portalSavedList.create({ data: { accountId: p.accountId, name, lines: { create: lines } }, select: { id: true } });
    return { ok: true as const, id: created.id };
  });
}

export async function renameSavedList(p: PortalPrincipal, listId: string, rawName: string): Promise<{ ok: true } | Fail> {
  const name = cleanName(rawName);
  if (!name) return { ok: false, status: 400, message: "Give the list a name of up to 60 characters." };
  const own = await prisma.portalSavedList.findFirst({ where: { id: listId, accountId: p.accountId }, select: { id: true } });
  if (!own) return notFound;
  const clash = await prisma.portalSavedList.findFirst({ where: { accountId: p.accountId, name, id: { not: listId } }, select: { id: true } });
  if (clash) return { ok: false, status: 409, message: `You already have a list called "${name}".` };
  await prisma.portalSavedList.update({ where: { id: listId }, data: { name } });
  return { ok: true };
}

export async function deleteSavedList(p: PortalPrincipal, listId: string): Promise<{ ok: true } | Fail> {
  const r = await prisma.portalSavedList.deleteMany({ where: { id: listId, accountId: p.accountId } });
  return r.count === 1 ? { ok: true } : notFound;
}

/** A new draft from a list: the products that can still be ordered, at the list's quantities. The list is untouched. */
export async function draftFromList(p: PortalPrincipal, listId: string): Promise<{ ok: true; draftId: string; copied: number; skipped: number } | Fail> {
  const l = await getSavedList(p, listId);
  if (!l) return notFound;
  const copy = l.lines.filter((x) => x.orderable);
  const d = await createDraft(p, copy.map((x) => ({ productId: x.productId, quantity: x.quantity, unitCode: x.unit || null })));
  if (!d.ok) return d;
  return { ok: true, draftId: d.id, copied: copy.length, skipped: l.lines.length - copy.length };
}

// ---------------------------------------------------------------------------------------------------------------

/** price: the customer's price-list price, only when their prices are switched on (null otherwise or if none). */
export type FrequentProduct = { productId: string; name: string; unit: string; orders: number; lastQuantity: string; price: string | null };

export const FREQUENT_DAYS = 180;
export const FREQUENT_TAKE = 12;

/**
 * The products this customer ordered most often in the last 180 days (by number of orders, staff-taken orders
 * included), that can still be ordered, with the quantity of the latest order. Rejected, cancelled and demo orders
 * do not count. Only real product lines count: a line with no product chosen is never guessed.
 */
export async function frequentProducts(p: PortalPrincipal, now = new Date()): Promise<FrequentProduct[]> {
  const since = new Date(now.getTime() - FREQUENT_DAYS * 86_400_000);
  const lines = await prisma.orderLine.findMany({
    where: {
      productId: { not: null },
      order: { customerId: p.customerId, isDemo: false, status: { notIn: ["DRAFT", "REJECTED", "CANCELLED"] }, createdAt: { gte: since } },
      product: ORDERABLE,
    },
    orderBy: { order: { createdAt: "desc" } },
    take: 5000,
    select: { orderId: true, requestedQuantity: true, requestedUnitCode: true, product: { select: { id: true, itemName: true, unitOfMeasure: true, category: true } } },
  });
  const byProduct = new Map<string, { name: string; unit: string; orders: Set<string>; lastQuantity: string | null }>();
  for (const l of lines) {
    const pr = l.product!;
    const unit = sellUnit(pr);
    const e = byProduct.get(pr.id) ?? { name: pr.itemName, unit, orders: new Set<string>(), lastQuantity: null };
    e.orders.add(l.orderId);
    // Newest first: the first line seen in the product's own unit gives the quantity to suggest.
    if (e.lastQuantity === null && unit && l.requestedUnitCode.toUpperCase() === unit.toUpperCase()) e.lastQuantity = D(l.requestedQuantity).toString();
    byProduct.set(pr.id, e);
  }
  const top = [...byProduct.entries()]
    .filter(([, e]) => e.lastQuantity !== null)
    .sort((a, b) => b[1].orders.size - a[1].orders.size || a[1].name.localeCompare(b[1].name))
    .slice(0, FREQUENT_TAKE);
  const { prices } = await pricesFor(p, top.map(([id]) => id));
  return top.map(([productId, e]) => ({ productId, name: e.name, unit: e.unit, orders: e.orders.size, lastQuantity: e.lastQuantity!, price: prices.get(productId) ?? null }));
}
