/**
 * Milestone 23 -- "Same price as" rules (pure, no database).
 *
 * A follower product sells at its leader's price on one price list. The
 * rules keep that unambiguous:
 *  - a product cannot follow itself;
 *  - one level only: a leader never follows another product, and a product
 *    that others follow cannot itself become a follower (no chains, no loops);
 *  - both must be active products;
 *  - when both have a unit, the units must agree -- a per-KG price copied onto
 *    a product sold per BOX would be a wrong price, not the same one.
 */

export type LinkSide = {
  id: string;
  name: string;
  unit: string | null;
  active: boolean;
  /** Name of the product this one already follows on the list, if any. */
  follows: string | null;
  /** How many products already follow this one on the list. */
  followers: number;
};

export function linkProblem(follower: LinkSide, leader: LinkSide): string | null {
  if (follower.id === leader.id) return "A product cannot follow its own price.";
  if (!follower.active) return `${follower.name} is not an active product.`;
  if (!leader.active) return `${leader.name} is not an active product.`;
  if (leader.follows) return `${leader.name} itself follows ${leader.follows}. Link to ${leader.follows} instead.`;
  if (follower.followers > 0) return `${follower.followers} product${follower.followers === 1 ? "" : "s"} already follow${follower.followers === 1 ? "s" : ""} ${follower.name}. Remove ${follower.followers === 1 ? "that link" : "those links"} first, or make ${follower.name} the one others follow.`;
  const a = normUnit(follower.unit);
  const b = normUnit(leader.unit);
  if (a && b && a !== b) return `${follower.name} is sold per ${a} but ${leader.name} is priced per ${b}. They cannot share one price.`;
  return null;
}

const normUnit = (u: string | null): string | null => {
  const t = (u ?? "").trim().toUpperCase();
  return t ? t : null;
};

/** What a follower's entries become: an exact copy of the leader's, carrying the follower's own SAP code. */
export function mirroredEntries<E extends { unitPrice: unknown; validFrom: Date; validTo: Date | null }>(
  leaderEntries: readonly E[],
  follower: { priceListId: string; productId: string; sapItemCode: string },
): { priceListId: string; productId: string; sapItemCodeSnapshot: string; unitPrice: E["unitPrice"]; validFrom: Date; validTo: Date | null; isDemo: false; source: "LINKED" }[] {
  return leaderEntries.map((e) => ({ priceListId: follower.priceListId, productId: follower.productId, sapItemCodeSnapshot: follower.sapItemCode, unitPrice: e.unitPrice, validFrom: e.validFrom, validTo: e.validTo, isDemo: false as const, source: "LINKED" as const }));
}
