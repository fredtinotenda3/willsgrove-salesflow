/**
 * Milestone 2B, rebuilt in Milestone 76: one description to one SAP product, for the review screen and line costs.
 * The same matcher the New order page, the portal and the assistant use (lib/matching/order-matcher.ts).
 */
import "server-only";
import { matchOrderLines } from "@/lib/matching/order-matcher";

export type ProductMatchCandidate = {
  productId: string;
  sapItemCode: string;
  itemName: string;
  score: number;
};

export type ProductMatchResult = {
  /** Non-null only when the match is certain enough to pre-select. */
  matchedProductId: string | null;
  matchConfidence: number | null;
  matchSource: "NONE" | "ALIAS" | "FUZZY";
  candidates: ProductMatchCandidate[];
};

export const MAX_CANDIDATES = 5;

export async function matchProductDescription(description: string, customerId: string | null): Promise<ProductMatchResult> {
  const [m] = await matchOrderLines([{ text: description }], customerId);
  if (!m || (!m.product && m.suggestions.length === 0)) return { matchedProductId: null, matchConfidence: null, matchSource: "NONE", candidates: [] };
  return {
    matchedProductId: m.product?.id ?? null,
    matchConfidence: m.score,
    matchSource: m.source === "ALIAS" ? "ALIAS" : "FUZZY",
    candidates: m.suggestions.slice(0, MAX_CANDIDATES).map((s) => ({ productId: s.product.id, sapItemCode: s.product.code, itemName: s.product.name, score: s.score })),
  };
}
