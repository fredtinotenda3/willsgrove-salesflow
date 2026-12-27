import { compare, describe, matchRow, priceBasis, unitKind, type CatalogueIndex, type IndexedProduct } from "@/lib/pricing/price-book-core";

/**
 * Milestone 65 -- which SAP product an order line means, from the words on the customer's PO. Pure.
 *
 *   KEEP    the product on the line fits the words (or a person linked it and nothing contradicts it)
 *   USE     another product is the certain one: the words name it exactly, or it is the twin of the linked product that
 *           SAP really invoices ("Apple Fuji Per Kg" 0003 and "Apples Fuji Kg" 0624 are one item; TM is invoiced on 0624)
 *   ASK     the words contradict the linked product (another size, a box against a pack), or several products fit
 */
export type LineMatch = { kind: "KEEP" } | { kind: "USE"; code: string; why: string } | { kind: "ASK"; why: string };

export type MatchContext = {
  index: CatalogueIndex;
  /** Codes SAP invoices use for this customer. */
  invoiced: ReadonlySet<string>;
  /** This customer's SAP price of a code, if known. */
  priceOf: (code: string) => string | null;
  /** The product a person confirmed earlier for these words, for this customer. */
  alias: string | null;
};

const near = (a: string | null, b: string | null) => a !== null && b !== null && Number(b) > 0 && Math.abs(Number(a) / Number(b) - 1) <= 0.02;
const name = (p: { code: string; name: string }) => `${p.code} ${p.name.replace(/\s+/g, " ").trim()}`;

/** One of several products that are the same item: the one SAP invoices, else the one whose price is on the line. */
function pick(options: readonly IndexedProduct[], price: string | null, ctx: MatchContext): IndexedProduct | null {
  if (options.length === 1) return options[0]!;
  for (const keep of [(p: IndexedProduct) => ctx.invoiced.has(p.code), (p: IndexedProduct) => near(price, ctx.priceOf(p.code)), (p: IndexedProduct) => ctx.invoiced.has(p.code) && near(price, ctx.priceOf(p.code))]) {
    const some = options.filter(keep);
    if (some.length === 1) return some[0]!;
  }
  return null;
}

export function matchLine(wording: string, linkedCode: string | null, price: string | null, ctx: MatchContext): LineMatch {
  const linked = linkedCode ? (ctx.index.byCode.get(linkedCode) ?? null) : null;
  const words = describe(wording);
  const found = matchRow(ctx.index, { code: null, name: wording }, { codeIsSap: false, allowEquivalents: true });
  const certain = found.confidence === "HIGH" && found.product ? [found.product, ...found.equivalents].map((p) => ctx.index.byCode.get(p.code)!).filter(Boolean) : [];

  if (linked) {
    const c = compare(words, linked.attrs);
    if (c.level !== "DIFFERENT" || certain.some((p) => p.code === linked.code)) {
      if (ctx.invoiced.has(linked.code)) return { kind: "KEEP" };
      const twins = (certain.some((p) => p.code === linked.code) ? certain : (ctx.index.byKey.get(linked.attrs.key) ?? [])).filter((p) => p.code !== linked.code && ctx.invoiced.has(p.code) && unitKind(p.unit) === unitKind(linked.unit));
      const twin = twins.length > 0 ? pick(twins, price, ctx) : null;
      return twin ? { kind: "USE", code: twin.code, why: "the code SAP invoices for this item" } : { kind: "KEEP" };
    }
    const better = certain.length > 0 ? pick(certain, price, ctx) : null;
    if (better) return { kind: "USE", code: better.code, why: "the PO names this item" };
    // A person linked it under another name ("PACK CHOI" -> Pak Choi): only a contradicting size, count, colour of
    // pack or basis is worth a question, and not when the line already carries that product's SAP price.
    const clash = c.level === "DIFFERENT" ? c.conflicts.filter((x) => !x.startsWith("different words")) : [];
    if (clash.length === 0 || near(price, ctx.priceOf(linked.code))) return { kind: "KEEP" };
    return { kind: "ASK", why: `the line points at ${name(linked)}, but the PO says otherwise (${clash.join("; ")})` };
  }

  const alias = ctx.alias ? (ctx.index.byCode.get(ctx.alias) ?? null) : null;
  if (alias && compare(words, alias.attrs).level !== "DIFFERENT") return { kind: "USE", code: alias.code, why: "confirmed earlier for this customer" };
  const one = certain.length > 0 ? pick(certain, price, ctx) : null;
  if (one) return { kind: "USE", code: one.code, why: "the PO names this item" };
  // Close but not identical: certain only when SAP invoices exactly one of them to this customer at the price on the line.
  const close = [...(found.product ? [found.product.code] : []), ...found.suggestions.map((s) => s.code)].map((c) => ctx.index.byCode.get(c)).filter((p): p is IndexedProduct => p !== undefined);
  const unique = [...new Map(close.map((p) => [p.code, p])).values()];
  const sold = unique.filter((p) => ctx.invoiced.has(p.code) && near(price, ctx.priceOf(p.code)) && compare(words, p.attrs).level === "NEAR");
  if (sold.length === 1) return { kind: "USE", code: sold[0]!.code, why: "SAP invoices this item at the price on the line" };
  return { kind: "ASK", why: `no SAP product on this line${unique.length ? `; it may be ${unique.slice(0, 3).map(name).join(" or ")}` : ""}: choose it on the order` };
}

/**
 * True when the quantity on the line already counts the product's own unit, so only the unit's name was wrong: the PO
 * says "1.5KG" (a pack) or "P/KG", or says nothing and the price on the line is the price of one unit.
 */
export function quantityIsInUnit(wording: string, unit: string, price: string | null, sapPrice: string | null): boolean {
  const basis = priceBasis(describe(wording));
  return basis === "UNSTATED" ? price !== null && sapPrice !== null && Math.abs(Number(price) / Number(sapPrice) - 1) <= 0.25 : basis === unitKind(unit);
}
