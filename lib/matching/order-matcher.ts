import "server-only";
import { prisma } from "@/lib/prisma";
import { normalizeMatchText } from "@/lib/matching/normalize";
import { contradicts, fittingIds, indexForOrders, matchOrderLine, sameItem, wordingKey, type Evidence, type OrderIndex, type OrderProduct, type OrderSuggestion, type OrderWording } from "@/lib/matching/order-match";
import { resolveCustomerPriceListPrices } from "@/lib/order-price-resolution";

/**
 * Milestone 76 -- matches order lines to the Products page: what people confirmed before, then the words themselves
 * (order-match.ts), with SAP invoices deciding between codes that are one item. Reads only.
 *
 * Kept in memory per server instance: the read catalogue and what all customers' confirmed wordings mean (both rebuilt as
 * soon as one changes), and how often SAP invoices each code (five minutes).
 */
const FRESH_FOR = 5 * 60_000;
let catalogue: { version: string; index: OrderIndex } | null = null;
let shared: { at: number; version: string; invoiced: Map<string, number>; learned: Map<string, string | null> } | null = null;

export async function orderCatalogue(): Promise<OrderIndex> {
  return (await loadCatalogue()).index;
}

async function loadCatalogue(): Promise<{ version: string; index: OrderIndex }> {
  const where = { status: "ACTIVE" as const };
  const seen = await prisma.product.aggregate({ where, _count: { _all: true }, _max: { updatedAt: true } });
  const version = `${seen._count._all}:${seen._max.updatedAt?.getTime() ?? 0}`;
  if (catalogue?.version !== version) {
    const rows = await prisma.product.findMany({ where, select: { id: true, sapItemCode: true, itemName: true, unitOfMeasure: true, category: true } });
    catalogue = { version, index: indexForOrders(rows.map((p) => ({ id: p.id, code: p.sapItemCode, name: p.itemName, unit: p.unitOfMeasure, category: p.category }))) };
  }
  return catalogue;
}

const REAL_INVOICE = { isDemo: false, isCancelledOrReversed: false } as const;

async function loadShared(products: string, index: OrderIndex) {
  const known = await prisma.productAlias.aggregate({ where: { isDemo: false }, _count: { _all: true }, _max: { updatedAt: true } });
  const version = `${products}|${known._count._all}:${known._max.updatedAt?.getTime() ?? 0}`;
  if (shared && shared.version === version && Date.now() - shared.at < FRESH_FOR) return shared;
  const [lines, aliases] = await Promise.all([
    prisma.sapInvoiceLine.groupBy({ by: ["sapItemCode"], where: { sapItemCode: { not: null }, sapInvoice: REAL_INVOICE }, _count: { _all: true } }),
    prisma.productAlias.findMany({ where: { isDemo: false }, orderBy: { lastConfirmedAt: "desc" }, take: 20_000, select: { customerId: true, rawText: true, productId: true } }),
  ]);
  // What a wording means to everyone: only while every customer who confirmed it agrees, and never against the words.
  const learned = new Map<string, string | null>();
  const latest = new Set<string>();
  for (const a of aliases) {
    const key = wordingKey(index, { text: a.rawText });
    if (!key || latest.has(`${a.customerId}|${key}`)) continue;
    latest.add(`${a.customerId}|${key}`);
    if (contradicts(index, { text: a.rawText }, a.productId)) continue;
    const had = learned.get(key);
    learned.set(key, had === undefined || (had !== null && sameItem(index, had, a.productId)) ? (had ?? a.productId) : null);
  }
  shared = { at: Date.now(), version, invoiced: new Map(lines.map((l) => [l.sapItemCode!, l._count._all])), learned };
  return shared;
}

export type LineMatch = {
  product: OrderProduct | null;
  source: "ALIAS" | "TEXT" | "NONE";
  score: number;
  /** Why this product, when it is more than the words. */
  note: string | null;
  suggestions: OrderSuggestion[];
};

/** A choice at or above this needs no second look: the words and the product differ in nothing that matters. */
export const SURE = 0.9;

export async function matchOrderLines(wordings: readonly OrderWording[], customerId: string | null): Promise<LineMatch[]> {
  if (wordings.length === 0) return [];
  const { version, index } = await loadCatalogue();
  const texts = [...new Set(wordings.map((w) => normalizeMatchText(w.text)).filter(Boolean))];
  const [all, customer, own, global] = await Promise.all([
    loadShared(version, index),
    customerId ? prisma.customer.findUnique({ where: { id: customerId }, select: { sapCustomerCode: true } }) : null,
    customerId ? prisma.productAlias.findMany({ where: { customerId }, orderBy: { lastConfirmedAt: "desc" }, take: 3000, select: { rawText: true, normalizedText: true, productId: true, timesConfirmed: true } }) : [],
    prisma.productAlias.findMany({ where: { customerId: null, normalizedText: { in: texts } }, orderBy: { lastConfirmedAt: "desc" }, select: { rawText: true, normalizedText: true, productId: true, timesConfirmed: true } }),
  ]);
  const candidates = [...new Set(wordings.flatMap((w) => fittingIds(index, w)))];
  const [invoiced, prices] = await Promise.all([
    customer?.sapCustomerCode
      ? prisma.sapInvoiceLine.groupBy({ by: ["sapItemCode"], where: { sapItemCode: { not: null }, sapInvoice: { ...REAL_INVOICE, customerSapCode: customer.sapCustomerCode } }, _count: { _all: true } })
      : [],
    candidates.length > 0 ? resolveCustomerPriceListPrices(prisma, customerId, candidates) : null,
  ]);
  const mine = new Map(invoiced.map((l) => [l.sapItemCode!, l._count._all]));
  const evidence: Evidence = { customer: (c) => mine.get(c) ?? 0, anyone: (c) => all.invoiced.get(c) ?? 0, price: (id) => prices?.priceByProductId.get(id) ?? null };

  type Remembered = (typeof own)[number];
  const byText = new Map<string, Remembered>();
  for (const a of [...own, ...global]) if (!byText.has(a.normalizedText)) byText.set(a.normalizedText, a);
  const byKey = new Map<string, Remembered>();
  for (const a of own) {
    const key = wordingKey(index, { text: a.rawText });
    if (key && !byKey.has(key)) byKey.set(key, a);
  }

  return wordings.map((w): LineMatch => {
    const words = matchOrderLine(index, w, evidence);
    const key = wordingKey(index, w);
    const list = (first: OrderProduct, why: string, score: number) => [{ product: first, score, why }, ...words.suggestions.filter((s) => s.product.id !== first.id)].slice(0, 6);
    const remembered = byText.get(normalizeMatchText(w.text)) ?? (key ? byKey.get(key) : undefined);
    const known = remembered ? index.byId.get(remembered.productId) : undefined;
    let suggestions = words.suggestions;
    if (remembered && known) {
      const clash = contradicts(index, w, known.id);
      // One substitution must not teach the wrong size for ever: a choice against the words counts from the second time.
      if (!clash || (remembered.timesConfirmed >= 2 && words.score < 1)) {
        // The same item under two SAP codes: the one this customer is invoiced on.
        const better = words.product && words.product.id !== known.id && sameItem(index, words.product.id, known.id) && evidence.customer(words.product.code) > evidence.customer(known.code) ? words.product : null;
        const product = better ?? orderProduct(known);
        return { product, source: "ALIAS", score: 1, note: clash ? `confirmed ${remembered.timesConfirmed} times before, although it is ${clash}` : null, suggestions: list(product, "confirmed before", 1) };
      }
      if (!words.product) suggestions = list(orderProduct(known), `chosen before, but it is ${clash}`, 0.79);
    }
    if (words.product && words.score >= SURE) return { ...words, source: "TEXT" };
    const agreed = key ? all.learned.get(key) : null;
    const others = agreed ? index.byId.get(agreed) : undefined;
    if (others && !contradicts(index, w, others.id)) return { product: orderProduct(others), source: "ALIAS", score: SURE, note: "confirmed for these words on other orders", suggestions: list(orderProduct(others), "confirmed on other orders", SURE) };
    return { ...words, source: words.product ? "TEXT" : "NONE", suggestions };
  });
}

const orderProduct = (p: OrderProduct): OrderProduct => ({ id: p.id, code: p.code, name: p.name, unit: p.unit, category: p.category });

/** Product ids for words typed in a search box, best first: what the words mean, then the closest. */
export async function searchByMeaning(text: string): Promise<{ chosen: string | null; closest: string[] }> {
  const { version, index } = await loadCatalogue();
  const all = await loadShared(version, index);
  const m = matchOrderLine(index, { text }, { customer: () => 0, anyone: (c) => all.invoiced.get(c) ?? 0, price: () => null });
  return { chosen: m.product?.id ?? null, closest: m.suggestions.map((s) => s.product.id) };
}
