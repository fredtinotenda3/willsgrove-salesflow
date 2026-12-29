import { Prisma, RecordStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { searchByMeaning } from "@/lib/matching/order-matcher";

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

const MAX_PAGE = 100000;
const MAX_SEARCH_LENGTH = 100;

export type ProductListQuery = {
  search: string;
  category: string | null;
  status: RecordStatus | null;
  page: number;
  pageSize: number;
  /**
   * "lookup" = the as-you-type pickers (order lines, quotations, PO review):
   * no catalogue stats / category counts and no sourceData JSON, so each
   * keystroke costs two indexed queries instead of six.
   */
  view?: "full" | "lookup";
};

export type ParsedProductListQuery =
  | { ok: true; query: ProductListQuery }
  | { ok: false; message: string };

function readInteger(
  value: string | null,
  fallback: number,
  min: number,
  max: number
): number | null {
  if (value === null || value === "") {
    return fallback;
  }

  if (!/^\d+$/.test(value)) {
    return null;
  }

  const parsed = Number(value);

  if (parsed < min || parsed > max) {
    return null;
  }

  return parsed;
}

export function parseProductListQuery(
  params: URLSearchParams
): ParsedProductListQuery {
  const page = readInteger(params.get("page"), 1, 1, MAX_PAGE);

  if (page === null) {
    return { ok: false, message: "Invalid page number." };
  }

  const pageSize = readInteger(
    params.get("pageSize"),
    DEFAULT_PAGE_SIZE,
    1,
    MAX_PAGE_SIZE
  );

  if (pageSize === null) {
    return {
      ok: false,
      message: `pageSize must be between 1 and ${MAX_PAGE_SIZE}.`,
    };
  }

  const search = (params.get("search") ?? "").trim();

  if (search.length > MAX_SEARCH_LENGTH) {
    return {
      ok: false,
      message: `Search text must be ${MAX_SEARCH_LENGTH} characters or fewer.`,
    };
  }

  const rawCategory = (params.get("category") ?? "").trim();
  const category =
    rawCategory === "" || rawCategory.toLowerCase() === "all"
      ? null
      : rawCategory;

  const rawStatus = (params.get("status") ?? "").trim().toUpperCase();
  let status: RecordStatus | null = null;

  if (rawStatus === "ACTIVE") {
    status = RecordStatus.ACTIVE;
  } else if (rawStatus === "INACTIVE") {
    status = RecordStatus.INACTIVE;
  } else if (rawStatus !== "" && rawStatus !== "ALL") {
    return {
      ok: false,
      message: "status must be ACTIVE, INACTIVE or ALL.",
    };
  }

  return {
    ok: true,
    query: { search, category, status, page, pageSize, view: params.get("view") === "lookup" ? "lookup" : "full" },
  };
}

// The original SAP barcode text is only returned when the barcode field was
// stored as empty even though SAP had a (non-numeric) value, so the screen can
// explain why.
function readUnusableSourceBarcode(
  barcode: string | null,
  sourceData: Prisma.JsonValue | null
): string | null {
  if (barcode !== null) {
    return null;
  }

  if (
    sourceData === null ||
    typeof sourceData !== "object" ||
    Array.isArray(sourceData)
  ) {
    return null;
  }

  const original = sourceData["BARCODE"];

  if (typeof original === "string" && original.trim() !== "") {
    return original;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Catalogue search
//
// Every word typed must appear (in any order) in the item name, or match the
// SAP code / barcode -- "apple red" finds "Apples Top Red 1.5Kg". Each word
// is reduced to a stem first so singular/plural spellings still match the
// catalogue's wording: "strawberry" -> "strawberr" finds "Strawberries 250G",
// "tomatoes" -> "tomato", "lemons" -> "lemon". Results are then RANKED by
// relevance (exact code, name starting with the search, words starting with
// the search terms, active before inactive, simpler names first) instead of
// plain A-Z, so "Lemons Per Kg" is not pushed off the list by "Lemon
// Cordial", "Lemon Curd", "Lemon Juice"...
// ---------------------------------------------------------------------------

const SEARCH_RANK_POOL = 2000;

export function searchStem(token: string): string {
  const t = token.toLowerCase();
  if (t.length > 4 && t.endsWith("ies")) return t.slice(0, -3); // strawberries -> strawberr
  if (t.length > 4 && t.endsWith("y")) return t.slice(0, -1); // strawberry -> strawberr
  if (t.length > 4 && /(oes|ches|shes|xes)$/.test(t)) return t.slice(0, -2); // tomatoes -> tomato
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss")) return t.slice(0, -1); // lemons -> lemon
  return t;
}

export function searchTokens(search: string): string[] {
  return search
    .toLowerCase()
    .split(/[\s,;]+/)
    .map((t) => t.replace(/^[^a-z0-9]+|[^a-z0-9/.]+$/g, ""))
    .filter(Boolean)
    .slice(0, 8);
}

export function buildProductSearchWhere(search: string): Prisma.ProductWhereInput | null {
  const tokens = searchTokens(search);
  if (tokens.length === 0) return null;
  return {
    AND: tokens.map((token) => ({
      OR: [
        { itemName: { contains: searchStem(token), mode: "insensitive" as const } },
        { sapItemCode: { contains: token, mode: "insensitive" as const } },
        { barcode: { contains: token } },
      ],
    })),
  };
}

/** Higher is more relevant. Pure, so it is unit-tested. */
export function productSearchScore(search: string, product: { itemName: string; sapItemCode: string; status?: RecordStatus | string }): number {
  const q = search.trim().toLowerCase();
  const name = product.itemName.toLowerCase();
  const code = product.sapItemCode.toLowerCase();
  const tokens = searchTokens(search);
  const words = name.split(/[\s\-/(),.]+/).filter(Boolean);
  let score = 0;
  if (code === q) score += 1000;
  else if (code.startsWith(q)) score += 300;
  if (name === q) score += 600;
  if (name.startsWith(q)) score += 250;
  else if (tokens[0] && name.startsWith(searchStem(tokens[0]))) score += 180;
  for (const token of tokens) {
    const stem = searchStem(token);
    if (words.some((w) => w.startsWith(stem))) score += 60;
    else if (name.includes(stem)) score += 15;
  }
  // Willsgrove sells fresh produce: items named with a selling measure
  // ("Lemons 1Kg", "Lemon per kg", "Blueberries 125G Pnt") come before
  // processed goods that merely contain the word ("Lemon Loaf").
  if (/\b(per\s*kg|p\/kg|lse|\d+(\.\d+)?\s*kgs?|pnt|ptn|punnet|each|head|bunch)\b/i.test(name)) score += 40;
  if (product.status === RecordStatus.INACTIVE) score -= 500;
  score -= Math.min(60, name.length) / 2; // simpler names first
  return score;
}

const PRODUCT_LIST_SELECT = {
        id: true,
        sapItemCode: true,
        itemName: true,
        barcode: true,
        category: true,
        status: true,
        importedAt: true,
        sourceData: true,
        // Real-world fix: order-line entry (app/orders/new/page.tsx) reuses
        // this same search for its catalogue lookup and auto-fills the
        // Unit field from this once a product is picked -- additive, the
        // Products page itself doesn't render it.
        unitOfMeasure: true,
      } satisfies Prisma.ProductSelect;

/**
 * One page of rows. Without a search: A-Z by name, paged in the database
 * (unchanged). With a search: every match (up to SEARCH_RANK_POOL) is
 * ranked by relevance first, then the page is cut from that ranking.
 */
async function findPageRows(where: Prisma.ProductWhereInput, query: ProductListQuery): Promise<{ rows: ProductListRow[]; total: number | null }> {
  if (!query.search) {
    const rows = await prisma.product.findMany({
      where,
      orderBy: [{ itemName: "asc" }, { sapItemCode: "asc" }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: PRODUCT_LIST_SELECT,
    });
    return { rows, total: null };
  }
  // One narrow scan (4 short columns, trigram-indexed ILIKE) gives both the
  // ranking pool and -- when the pool isn't full -- the exact match count,
  // so no second COUNT(*) over the same ILIKE filter is needed.
  const candidates = await prisma.product.findMany({
    where,
    select: { id: true, itemName: true, sapItemCode: true, status: true },
    orderBy: [{ itemName: "asc" }, { sapItemCode: "asc" }],
    take: SEARCH_RANK_POOL + 1,
  });
  const total = candidates.length <= SEARCH_RANK_POOL ? candidates.length : null;
  const ranked = candidates
    .slice(0, SEARCH_RANK_POOL)
    .map((c) => ({ id: c.id, name: c.itemName, score: productSearchScore(query.search, c) }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const pageIds = ranked.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map((r) => r.id);
  if (pageIds.length === 0) return { rows: [], total };
  const rows = await prisma.product.findMany({ where: { id: { in: pageIds } }, select: PRODUCT_LIST_SELECT });
  const position = new Map(pageIds.map((id, i) => [id, i]));
  return { rows: rows.sort((a, b) => position.get(a.id)! - position.get(b.id)!), total };
}

type ProductListRow = Prisma.ProductGetPayload<{ select: typeof PRODUCT_LIST_SELECT }>;

function toListProduct(product: ProductListRow) {
  return {
    id: product.id,
    sapItemCode: product.sapItemCode,
    itemName: product.itemName,
    barcode: product.barcode,
    category: product.category,
    status: product.status,
    unitOfMeasure: product.unitOfMeasure,
    importedAt: product.importedAt ? product.importedAt.toISOString() : null,
    unusableSourceBarcode: readUnusableSourceBarcode(product.barcode, product.sourceData),
  };
}

export async function listProducts(query: ProductListQuery) {
  const where: Prisma.ProductWhereInput = {};

  const searchWhere = query.search ? buildProductSearchWhere(query.search) : null;
  if (searchWhere) Object.assign(where, searchWhere);

  if (query.category) {
    where.category = query.category;
  }

  if (query.status) {
    where.status = query.status;
  }

  let page = await findPageRows(where, query);
  // Milestone 76: a picker is often given the customer's own words ("APPLES T/R P/KG"), which no SAP name contains.
  // What the words mean comes first, then the ordinary search.
  if (query.view === "lookup" && query.search && query.page === 1 && /[a-z]{3}/i.test(query.search)) {
    const meant = await searchByMeaning(query.search);
    const ids = page.rows.length === 0 ? meant.closest : meant.chosen ? [meant.chosen] : [];
    if (ids.length > 0) {
      const extra = await prisma.product.findMany({ where: { id: { in: ids }, ...(query.category ? { category: query.category } : {}), ...(query.status ? { status: query.status } : {}) }, select: PRODUCT_LIST_SELECT });
      const first = ids.flatMap((id) => extra.filter((p) => p.id === id));
      const rest = page.rows.filter((r) => !ids.includes(r.id));
      page = { rows: [...first, ...rest].slice(0, query.pageSize), total: page.total === null ? null : Math.max(page.total, first.length) };
    }
  }
  const filteredTotalPromise = page.total !== null ? Promise.resolve(page.total) : prisma.product.count({ where });

  if (query.view === "lookup") {
    const filteredTotal = await filteredTotalPromise;
    return {
      products: page.rows.map(toListProduct),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems: filteredTotal,
        totalPages: Math.max(1, Math.ceil(filteredTotal / query.pageSize)),
      },
      categories: [] as Array<{ name: string; count: number }>,
      stats: null,
    };
  }

  const [filteredTotal, total, active, withBarcode, groups] = await Promise.all([
    filteredTotalPromise,
    prisma.product.count(),
    prisma.product.count({ where: { status: RecordStatus.ACTIVE } }),
    prisma.product.count({ where: { barcode: { not: null } } }),
    prisma.product.groupBy({
      by: ["category"],
      _count: { _all: true },
      orderBy: { category: "asc" },
    }),
  ]);
  const rows = page.rows;

  const categories = groups
    .filter(
      (group): group is typeof group & { category: string } =>
        group.category !== null
    )
    .map((group) => ({
      name: group.category,
      count: group._count._all,
    }));

  return {
    products: rows.map(toListProduct),
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      totalItems: filteredTotal,
      totalPages: Math.max(1, Math.ceil(filteredTotal / query.pageSize)),
    },
    categories,
    stats: {
      total,
      active,
      inactive: total - active,
      itemGroups: categories.length,
      withBarcode,
    },
  };
}

/**
 * Milestone 16 (Production Readiness) fix: this function was imported by
 * lib/reporting/product-insights-queries.ts (Milestone 14's Product 360
 * composite assembly, `getProductProfile`) and referenced in a comment in
 * app/products/[id]/page.tsx, but was never actually defined anywhere in
 * the codebase -- a genuine pre-existing defect (not sandbox noise) that
 * surfaced as an ESLint parse error (a malformed `ReturnType<typeof>` at
 * the import's use site) rather than a clean "module has no exported
 * member" error, which is why it had not been caught by a prior
 * milestone's own `tsc`/`eslint` round. `Product.id` (a cuid), never the
 * SAP item code, is the lookup key -- see the Product 360 route's own
 * comment for why: a SAP item code with no master row has no profile
 * page at all (it only surfaces via the management overview's master-
 * data-quality ranking), so this function's only valid caller-supplied
 * key is the master record's own id. No `isDemo` filter is applied here,
 * mirroring `getCustomerById`'s own precedent above -- a direct id
 * lookup is never filtered by demo status; only list/aggregate queries
 * exclude demo rows by default.
 */
export async function getProductById(id: string) {
  return prisma.product.findUnique({
    where: { id },
    select: {
      id: true,
      sapItemCode: true,
      itemName: true,
      barcode: true,
      category: true,
      status: true,
      unitOfMeasure: true,
      packSize: true,
      isVariableWeight: true,
      vatCode: true,
      isDemo: true,
      importedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
}