/**
 * Turns parsed PO text into "ready to review" order data by matching it
 * against the live database: which Customer is this, and which catalogue
 * Product is each line. Never writes anything.
 *
 * Order of trust for each line:
 *   1. what a person confirmed for these words, this customer first
 *   2. the words themselves, read as item, variety, size and pack (lib/matching/order-match.ts)
 * Anything less than clear is returned as suggestions for the user to pick.
 */
import "server-only";
import { prisma } from "@/lib/prisma";
import { lookupCustomerAlias } from "@/lib/matching/aliases";
import { matchOrderLines, SURE } from "@/lib/matching/order-matcher";
import type { OrderProduct, OrderWording } from "@/lib/matching/order-match";
import { normalizeMatchText } from "@/lib/matching/normalize";
import { customerTokens, scoreCustomerName } from "@/lib/po-parse/customer-score";
import type { ParsedHeader, ParsedLine } from "@/lib/po-parse/types";
import { parsePackSize, packSizesEqual, sellingUnitFromName, toDecimalString, unitForProduct } from "@/lib/po-parse/units";

const MAX_SUGGESTIONS = 5;

// ---------------------------------------------------------------------------
// Customer
// ---------------------------------------------------------------------------

export type CustomerCandidate = { id: string; name: string; sapCustomerCode: string | null; storeCode: string | null; score: number };

export type CustomerResolution =
  | { status: "matched"; customer: CustomerCandidate; matchedOn: string; note: string | null; alternatives: CustomerCandidate[] }
  | { status: "ambiguous"; searchedFor: string[]; candidates: CustomerCandidate[] }
  | { status: "not_found"; searchedFor: string[] };

/**
 * The text a confirmed customer choice is remembered under: the document's
 * own customer name plus its Deliver To address ("Bindura NO 750 RAKWAY
 * AVENUE, BINDURA"). A bare store name like "Bindura" is shared by several
 * chains, so it is never remembered on its own; the address makes the key
 * specific to one delivery point.
 */
export function customerAliasKey(header: Pick<ParsedHeader, "customerNameCandidates" | "deliveryAddress">): string | null {
  const name = header.customerNameCandidates[0]?.trim();
  const address = header.deliveryAddress?.trim();
  if (!name || !address) return null;
  return `${name} ${address}`.slice(0, 500);
}

export async function resolveCustomer(header: ParsedHeader): Promise<CustomerResolution> {
  const searched = header.customerNameCandidates.filter((n) => n.trim() !== "");
  if (searched.length === 0) return { status: "not_found", searchedFor: [] };

  const key = customerAliasKey(header);
  for (const name of key ? [key, ...searched] : searched) {
    const alias = await lookupCustomerAlias(name);
    if (alias) {
      const c = await prisma.customer.findUnique({ where: { id: alias.customerId }, select: { id: true, name: true, sapCustomerCode: true, storeCode: true, status: true } });
      if (c && c.status === "ACTIVE") return { status: "matched", customer: { id: c.id, name: c.name, sapCustomerCode: c.sapCustomerCode, storeCode: c.storeCode, score: 1 }, matchedOn: name, note: null, alternatives: [] };
    }
  }

  const tokenSet = new Set<string>();
  for (const name of searched) for (const t of customerTokens(name)) tokenSet.add(t);
  if (tokenSet.size === 0) return { status: "not_found", searchedFor: searched };

  // Retrieval by DISTINCTIVE words only (4+ letters): a short word like "OK"
  // appears in hundreds of names and would fill the result cap before the
  // right branch ("Chisipite") is reached. Short words still count in scoring.
  const distinctive = [...tokenSet].filter((t) => t.length >= 4);
  const select = { id: true, name: true, sapCustomerCode: true, storeCode: true } as const;
  const perWord = await Promise.all(
    (distinctive.length > 0 ? distinctive : [...tokenSet]).slice(0, 10).map((t) =>
      prisma.customer.findMany({ where: { status: "ACTIVE", name: { contains: t, mode: "insensitive" as const } }, select, take: 150 })
    )
  );
  const rows = [...new Map(perWord.flat().map((r) => [r.id, r])).values()];

  const scored = new Map<string, CustomerCandidate & { via: string }>();
  for (const row of rows) {
    for (const name of searched) {
      const score = scoreCustomerName(name, row.name);
      const prev = scored.get(row.id);
      if (score > 0 && (!prev || score > prev.score)) scored.set(row.id, { ...row, score, via: name });
    }
  }
  // Candidates are in priority order (most specific first). The first one
  // that clearly identifies customers decides; a weaker, generic name later
  // in the list (a group letterhead) never overrides it.
  let ranked = [...scored.values()].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  for (const name of searched) {
    const forName = rows
      .map((row) => ({ ...row, score: scoreCustomerName(name, row.name), via: name }))
      .filter((r) => r.score >= 0.6)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
    if (forName.length > 0) {
      ranked = forName;
      break;
    }
  }
  if (ranked.length === 0 || ranked[0]!.score < 0.45) return { status: "not_found", searchedFor: searched };

  const top = ranked[0]!;
  const sameBest = ranked.filter((r) => Math.abs(r.score - top.score) < 0.02);
  const distinctNames = new Set(sameBest.map((r) => normalizeMatchText(r.name)));
  const queryTokens = customerTokens(top.via);

  // Several records with the very same name (SAP keeps duplicate BP codes): one business, pick the first and say so.
  if (sameBest.length > 1 && distinctNames.size === 1 && top.score >= 0.6) {
    const sorted = [...sameBest].sort((a, b) => (a.sapCustomerCode ?? "").localeCompare(b.sapCustomerCode ?? ""));
    return {
      status: "matched",
      customer: sorted[0]!,
      matchedOn: top.via,
      note: `${sameBest.length} customer records share this name -- ${sorted[0]!.sapCustomerCode ?? "the first"} was chosen. Change it if another account applies.`,
      alternatives: sorted.slice(1, MAX_SUGGESTIONS),
    };
  }

  const second = ranked.find((r) => normalizeMatchText(r.name) !== normalizeMatchText(top.name));
  const clear = top.score >= 0.75 && (!second || top.score - second.score >= 0.15) && (queryTokens.length >= 2 || !second);
  if (clear) {
    return { status: "matched", customer: top, matchedOn: top.via, note: null, alternatives: ranked.slice(1, MAX_SUGGESTIONS) };
  }
  return { status: "ambiguous", searchedFor: searched, candidates: ranked.slice(0, 12) };
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export type ProductSuggestionOut = {
  id: string;
  sapItemCode: string;
  itemName: string;
  unitOfMeasure: string | null;
  packSize: string | null;
  /** Milestone 18: catalogue category, so the fresh-produce unit rules apply (lib/po-parse/units.ts unitForProduct). */
  category?: string | null;
  score: number;
  /** Milestone 76: how a suggestion differs from the order's words ("500 g, not 250 g"). */
  why?: string;
};

export type ResolvedLine = ParsedLine & {
  matched: ProductSuggestionOut | null;
  matchSource: "ALIAS" | "TEXT" | "NONE";
  matchScore: number | null;
  /** Why this product, when the names are not simply the same. */
  matchNote: string | null;
  suggestions: ProductSuggestionOut[];
  /** Final values the form should show. */
  finalQuantity: string | null;
  finalUnit: string | null;
};

const asSuggestion = (p: OrderProduct, score: number, why?: string): ProductSuggestionOut => ({ id: p.id, sapItemCode: p.code, itemName: p.name, unitOfMeasure: p.unit, packSize: parsePackSize(p.name)?.label ?? null, category: p.category, score, ...(why ? { why } : {}) });

/** "Mangoes 2.5kg" where SAP sells mangoes per kg and no 2.5 kg pack: read as 2.5 kg of the loose item. */
function looseWording(line: ParsedLine): OrderWording | null {
  const text = line.description.replace(/\b\d+(?:[.,]\d+)?\s*(?:kgs?|kilos?|g|gms?|grams?)\b/gi, " ").replace(/\s+/g, " ").trim();
  return text && text !== line.description.trim() ? { text: `${text} per kg`, price: line.unitPrice } : null;
}

/** The unit column helps only when the quantity is counted in it; a weight read out of the description is not a unit. */
const wordingOf = (l: ParsedLine): OrderWording => ({ text: l.description, unit: l.measureOnly ? null : l.unit, price: l.unitPrice });

/** Chooses the quantity/unit shown in the form. The PO's own words win; the catalogue fills gaps. */
function finalise(r: Omit<ResolvedLine, "finalQuantity" | "finalUnit">): ResolvedLine {
  let qty = r.quantity;
  // The PO's own unit: written in a unit column, or (Willsgrove's rule) the selling unit at the END of the
  // customer's description -- "APPLES G/D P/KG" -> KG, "CAULIFLOWER 300G PNT" -> PNT, "CARROTS 1KG PAC" -> PKT,
  // "CUCUMBER ENGLISH EACH" -> EA. A bare pack size ("BABY MARROW 250G") states no selling unit, so the matched
  // SAP product's unit applies below.
  const statedUnit = r.unit ?? sellingUnitFromName(r.description);
  let unit = statedUnit;
  const warnings = [...r.warnings];

  if (r.matched) {
    const productUnit = unitForProduct(r.matched);
    if (r.measureOnly) {
      // "Mangoes 2.5kg": was that 2.5 kg of loose mangoes, or one 2.5 kg pack?
      const wrote = parsePackSize(r.description);
      const have = r.matched.packSize ? parsePackSize(r.matched.packSize) : parsePackSize(r.matched.itemName);
      const smallMeasure = r.quantity === null; // "broccoli 500g": a pack size with no count
      if (wrote && have && packSizesEqual(wrote, have) && (smallMeasure || (productUnit && productUnit.toUpperCase() !== "KG"))) {
        qty = "1";
        unit = productUnit ?? null;
        const idx = warnings.findIndex((w) => w.startsWith("Only a weight") || w.startsWith("Only a pack size"));
        if (idx !== -1) warnings.splice(idx, 1);
        warnings.push(`Read "${r.description}" as 1 x ${r.matched.itemName}. Change the quantity if you meant more.`);
      }
    }
    if (!unit && productUnit) unit = productUnit;
    // "English cucumber x 2" is a count; if the item sells per KG, the 2 may not be kilos.
    // Only for loose per-kg items ("Cucumber per kg"), not packs that merely end in a weight ("Apples 1.5Kg").
    if (!statedUnit && !r.measureOnly && sellingUnitFromName(r.matched.itemName) === "KG" && qty) {
      warnings.push(`The PO gives a count (${qty}) but ${r.matched.itemName} is sold per KG -- confirm the quantity.`);
    }
    // The catalogue sells this item in a different unit than the PO wrote (e.g. PO "PNT", catalogue "KG").
    if (unit && productUnit && unit.toUpperCase() !== productUnit.toUpperCase() && !r.measureOnly) {
      warnings.push(`PO unit ${unit} differs from the catalogue unit ${productUnit} -- check.`);
    }
  }
  if (!r.matched) warnings.push(r.suggestions.length > 0 ? "Choose the product: the closest are listed." : "No matching product found in the catalogue.");

  return { ...r, warnings, finalQuantity: qty, finalUnit: unit };
}

export async function resolveLines(lines: ParsedLine[], customerId: string | null): Promise<ResolvedLine[]> {
  const matches = await matchOrderLines(lines.map(wordingOf), customerId);
  const loose = lines.map((l, i) => (l.measureOnly && l.unit === "KG" && !matches[i]!.product ? looseWording(l) : null));
  const again = loose.some(Boolean) ? await matchOrderLines(loose.map((w) => w ?? { text: "" }), customerId) : null;
  const out = lines.map((line, i) => {
    const second = loose[i] && again?.[i]?.product ? again[i]! : null;
    const m = second ?? matches[i]!;
    // The customer's own item code (e.g. TM's "100071") never chooses a product: it is not a SAP code.
    const warnings = [...line.warnings, ...(m.product && m.note && m.score < SURE ? [`Matched to ${m.product.name.replace(/\s+/g, " ").trim()}: ${m.note}. Check it.`] : [])];
    return finalise({
      ...line,
      warnings,
      matched: m.product ? asSuggestion(m.product, m.score) : null,
      matchSource: m.source,
      matchScore: m.product || m.score > 0 ? Number(m.score.toFixed(3)) : null,
      matchNote: m.product ? m.note : null,
      suggestions: m.suggestions.map((x) => asSuggestion(x.product, x.score, x.why)),
    });
  });
  return out.map((l) => ({ ...l, finalQuantity: toDecimalString(Number(l.finalQuantity)) }));
}
