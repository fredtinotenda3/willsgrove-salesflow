/**
 * Milestone 45 (redesign Stage 3) -- global search, the pure part.
 *
 * The term is trimmed, whitespace-collapsed and capped; anything shorter than MIN_TERM is not searched (it would
 * match half the database). Kept free of Prisma so it is unit-tested and usable on the client.
 */
export const MIN_TERM = 2;
export const MAX_TERM = 80;
export const PER_KIND = 8;

export type SearchKind = "order" | "customer" | "product" | "trip";
export type SearchHit = { kind: SearchKind; id: string; label: string; detail: string; href: string };
export type SearchResult = { term: string; hits: Record<SearchKind, SearchHit[]>; truncated: Record<SearchKind, boolean> };

export const KIND_LABELS: Record<SearchKind, string> = { order: "Orders", customer: "Customers", product: "Products", trip: "Trips" };
export const KIND_ORDER: SearchKind[] = ["order", "customer", "product", "trip"];

/** The searchable term, or null when there is nothing worth searching. */
export function normaliseTerm(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(/\s+/g, " ").trim().slice(0, MAX_TERM).trim();
  return t.length >= MIN_TERM ? t : null;
}

export function emptyResult(term: string): SearchResult {
  return { term, hits: { order: [], customer: [], product: [], trip: [] }, truncated: { order: false, customer: false, product: false, trip: false } };
}

/** Rows are fetched PER_KIND + 1 deep, so one extra row means "there are more than shown". */
export function capped<T>(rows: T[]): { rows: T[]; truncated: boolean } {
  return rows.length > PER_KIND ? { rows: rows.slice(0, PER_KIND), truncated: true } : { rows, truncated: false };
}

export function totalHits(result: SearchResult): number {
  return KIND_ORDER.reduce((n, k) => n + result.hits[k].length, 0);
}
