import "server-only";
import { prisma } from "@/lib/prisma";
import { matchProductDescription } from "@/lib/matching/product-matcher";
import { resolveProductCosts } from "@/lib/order-cost-resolution";
import { normaliseCodeText, normaliseNameKey } from "@/lib/costs/line-cost-lookup-core";

/**
 * Finds the buying cost for order lines from whatever the line carries, strongest first:
 *   1. the chosen catalogue product (productId)
 *   2. the SAP item code (exactly, from the code box or a code written in the description)
 *   3. the description, as written on the PO: exact name, then a confirmed alias, then a confident fuzzy match
 * It never guesses between look-alike products: an ambiguous description returns no product, so no cost.
 * One cost query for the whole batch; description matching runs a few lines at a time.
 */
export type LineCostQuery = { key: string; productId?: string | null; code?: string | null; description?: string | null };

export type LineCostAnswer = {
  key: string;
  productId: string | null;
  productCode: string | null;
  productName: string | null;
  matchedBy: "PRODUCT" | "CODE" | "NAME" | "DESCRIPTION" | null;
  cost: { unitCost: string; unitOfMeasure: string } | null;
};

export const MAX_LINES_PER_LOOKUP = 300;
const MATCH_CONCURRENCY = 6;

type Hit = { id: string; sapItemCode: string; itemName: string };

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export async function lookupLineCosts(queries: readonly LineCostQuery[], currency: string, customerId: string | null = null): Promise<LineCostAnswer[]> {
  const list = queries.slice(0, MAX_LINES_PER_LOOKUP);
  const resolved = new Map<string, { hit: Hit; by: LineCostAnswer["matchedBy"] }>();

  // 1 + 2: by id and by code, in two queries for the whole batch.
  const ids = [...new Set(list.map((q) => q.productId).filter((v): v is string => Boolean(v)))];
  const codes = [...new Set(list.map((q) => normaliseCodeText(q.code)).filter((v): v is string => v !== null))];
  const [byId, byCode] = await Promise.all([
    ids.length ? prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, sapItemCode: true, itemName: true } }) : Promise.resolve([] as Hit[]),
    codes.length ? prisma.product.findMany({ where: { sapItemCode: { in: codes }, status: "ACTIVE", isDemo: false }, select: { id: true, sapItemCode: true, itemName: true } }) : Promise.resolve([] as Hit[]),
  ]);
  const idMap = new Map(byId.map((p) => [p.id, p]));
  const codeMap = new Map(byCode.map((p) => [p.sapItemCode, p]));

  // 3: the descriptions still unresolved. Same text is matched once.
  const pending = new Map<string, string>(); // name key -> raw description
  for (const q of list) {
    if (q.productId && idMap.has(q.productId)) continue;
    const code = normaliseCodeText(q.code);
    if (code && codeMap.has(code)) continue;
    const key = normaliseNameKey(q.description);
    if (key) pending.set(key, q.description!.trim());
  }
  const keys = [...pending.keys()];
  const exactRows = keys.length
    ? await prisma.product.findMany({ where: { status: "ACTIVE", isDemo: false, OR: [...pending.values()].map((name) => ({ itemName: { equals: name, mode: "insensitive" as const } })) }, select: { id: true, sapItemCode: true, itemName: true } })
    : [];
  const exactByName = new Map<string, Hit[]>();
  for (const p of exactRows) exactByName.set(normaliseNameKey(p.itemName)!, [...(exactByName.get(normaliseNameKey(p.itemName)!) ?? []), p]);

  const byDescription = new Map<string, { hit: Hit; by: "NAME" | "DESCRIPTION" } | null>();
  await mapLimit(keys, MATCH_CONCURRENCY, async (key) => {
    const exact = exactByName.get(key);
    if (exact && exact.length === 1) {
      byDescription.set(key, { hit: exact[0], by: "NAME" });
      return;
    }
    try {
      const m = await matchProductDescription(pending.get(key)!, customerId);
      if (m.matchedProductId) {
        const c = m.candidates.find((x) => x.productId === m.matchedProductId);
        if (c) {
          byDescription.set(key, { hit: { id: c.productId, sapItemCode: c.sapItemCode, itemName: c.itemName }, by: "DESCRIPTION" });
          return;
        }
      }
    } catch (error) {
      console.error("Line cost description match failed:", error instanceof Error ? error.message : "unknown error");
    }
    byDescription.set(key, null);
  });

  for (const q of list) {
    const byIdHit = q.productId ? idMap.get(q.productId) : undefined;
    const code = normaliseCodeText(q.code);
    const byCodeHit = code ? codeMap.get(code) : undefined;
    const key = normaliseNameKey(q.description);
    const byDesc = key ? byDescription.get(key) : undefined;
    if (byIdHit) resolved.set(q.key, { hit: byIdHit, by: "PRODUCT" });
    else if (byCodeHit) resolved.set(q.key, { hit: byCodeHit, by: "CODE" });
    else if (byDesc) resolved.set(q.key, byDesc);
  }

  const costs = await resolveProductCosts(prisma, [...new Set([...resolved.values()].map((r) => r.hit.id))], currency, new Date());
  return list.map((q) => {
    const r = resolved.get(q.key);
    if (!r) return { key: q.key, productId: null, productCode: null, productName: null, matchedBy: null, cost: null };
    const c = costs.get(r.hit.id);
    return { key: q.key, productId: r.hit.id, productCode: r.hit.sapItemCode, productName: r.hit.itemName, matchedBy: r.by, cost: c ? { unitCost: c.unitCost, unitOfMeasure: c.unitOfMeasure } : null };
  });
}
