/**
 * Milestone 20 -- matching a price sheet's item names to the product master
 * (pure, no database).
 *
 * A price sheet from another system (the retail chains' list, the buying
 * list) names items its own way ("APPLES CRISP PINK P/KG") and carries no SAP
 * code. Nothing here guesses: a row is MATCHED only when a person confirmed
 * that name before (an alias) or the name is identical to exactly one product
 * once punctuation and case are ignored. Everything else is only a SUGGESTION
 * that a person accepts or replaces, and a name that fits several products is
 * never auto-picked.
 */

export type MatchProduct = { id: string; code: string; name: string; unit: string | null };

export type MatchStatus = "MATCHED" | "SUGGESTED" | "CHOOSE";
export type MatchSource = "ALIAS" | "EXACT_NAME" | "SIMILAR_NAME";
export type Candidate = { productId: string; code: string; name: string; unit: string | null; score: number };
export type SheetMatch = {
  status: MatchStatus;
  source: MatchSource | null;
  /** The product to use: set for MATCHED and SUGGESTED, null for CHOOSE. */
  productId: string | null;
  candidates: Candidate[];
  /** Why a row has no automatic match (shown to the person). */
  reason: string | null;
};

/** Case and punctuation insensitive form of a name: the key of an alias and of "identical name". */
export function aliasKey(name: string): string {
  return name
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Words that mean the same thing in the two systems' names.
const UNIT_WORDS: Record<string, string> = { KILO: "KG", KILOS: "KG", KGS: "KG", KILOGRAM: "KG", GRAM: "G", GRAMS: "G", GR: "G" };
const IGNORED = new Set(["THE", "OF", "AND", "A", "P", "PER", "PKT", "PKTS", "PACK", "PACKS", "PNT", "PUNNET", "PKG", "ECON", "ECONO", "PTN", "PNP", "PAC", "SATCHET", "SACHET", "EACH", "EA", "LSE", "LOOSE", "IMP", "IMPORTED", "LOCAL"]);

const MULTIPACK = /\b\d+\s*X\s*\d/i;

/** Abbreviations and common misspellings the two systems use for the same thing (applied to both sides). */
const PHRASES: Array<[RegExp, string]> = [
  [/\bG S\b/g, "G SMITH"],
  [/\bG D\b/g, "G DEL"],
  [/\bT RED\b|\bT R\b/g, "TOP RED"],
  [/\bR G\b/g, "R GALA"],
  [/\bCRISP PINK\b|\bC\.? PINK\b/g, "C PINK"],
  [/\bBLUE BERRIES\b/g, "BLUEBERRIES"],
  [/\bBROCCOLLI\b/g, "BROCCOLI"],
  [/\bFORRELLE\b/g, "FORELLE"],
  [/\bSPINCH\b/g, "SPINACH"],
  [/\bBRINJALS?\b|\bEGG PLANTS?\b|\bAUBERGINES?\b/g, "BRINJAL"],
  [/\bCAPSICUMS?\b/g, "PEPPER"],
];

/** Tokens used to compare two names: sizes glued (1.5 KG -> 1.5KG), plurals folded, noise words dropped. */
export function nameTokens(name: string): string[] {
  let key = aliasKey(name);
  for (const [re, to] of PHRASES) key = key.replace(re, to);
  const spaced = key.replace(/(\d)\s+(KG|G|ML|L)\b/g, "$1$2");
  const out: string[] = [];
  for (const raw of spaced.split(" ")) {
    if (!raw) continue;
    let t = UNIT_WORDS[raw] ?? raw;
    if (/^\d/.test(t)) {
      out.push(t);
      continue;
    }
    if (IGNORED.has(t)) continue;
    if (t.length > 3 && t.endsWith("S") && !t.endsWith("SS")) t = t.slice(0, -1);
    out.push(t);
  }
  return out;
}

const isSize = (t: string) => /^\d+(\.\d+)?(KG|G|ML|L)$/.test(t);

function similarity(a: readonly string[], b: readonly string[]): number {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  const jaccard = inter / (A.size + B.size - inter);
  // How much of the sheet's own wording the product covers: a sheet name that is a shorter form of the product name still scores well.
  const contained = inter / A.size;
  const blended = (jaccard + contained) / 2;
  const sizesA = [...A].filter(isSize).sort().join(",");
  const sizesB = [...B].filter(isSize).sort().join(",");
  // Two names for different pack sizes are different items: never rank them as a good match.
  if (sizesA !== sizesB) return blended * 0.5;
  return blended;
}

export type ProductIndex = {
  products: readonly MatchProduct[];
  byKey: Map<string, MatchProduct[]>;
  byToken: Map<string, number[]>;
  tokens: string[][];
};

export function buildProductIndex(products: readonly MatchProduct[]): ProductIndex {
  const byKey = new Map<string, MatchProduct[]>();
  const byToken = new Map<string, number[]>();
  const tokens: string[][] = [];
  products.forEach((p, i) => {
    const key = aliasKey(p.name);
    byKey.set(key, [...(byKey.get(key) ?? []), p]);
    const t = nameTokens(p.name);
    tokens.push(t);
    for (const token of new Set(t)) byToken.set(token, [...(byToken.get(token) ?? []), i]);
  });
  return { products, byKey, byToken, tokens };
}

export const MAX_CANDIDATES = 4;
/** Below this a similar name is not even offered as a suggestion. */
export const MIN_SUGGESTION_SCORE = 0.5;
/** From this score the best product is pre-selected as a suggestion (a person can still change it). */
export const BEST_GUESS_SCORE = 0.7;

export function rankCandidates(index: ProductIndex, sheetName: string, limit = MAX_CANDIDATES): Candidate[] {
  const t = nameTokens(sheetName);
  if (t.length === 0) return [];
  const seen = new Set<number>();
  for (const token of new Set(t)) {
    // A size alone ("250G") would pull in thousands of unrelated products.
    if (isSize(token)) continue;
    for (const i of index.byToken.get(token) ?? []) seen.add(i);
  }
  const scored: Candidate[] = [];
  for (const i of seen) {
    const score = similarity(t, index.tokens[i]);
    if (score < MIN_SUGGESTION_SCORE) continue;
    const p = index.products[i];
    scored.push({ productId: p.id, code: p.code, name: p.name, unit: p.unit, score: Math.round(score * 100) / 100 });
  }
  scored.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name) || a.code.localeCompare(b.code));
  return scored.slice(0, limit);
}

/**
 * Decides one sheet row.
 *  - a name a person confirmed before (alias)            -> MATCHED
 *  - the same name as exactly one product                -> MATCHED
 *  - a close product of the same unit kind (>= 0.7; a tie is broken by unit wording, then the plainer name) -> SUGGESTED (pre-accepted, a person can change it)
 *  - nothing close, or the close ones have a different unit or extra words -> CHOOSE (a person picks)
 */
export function matchSheetName(index: ProductIndex, aliases: ReadonlyMap<string, string>, sheetName: string): SheetMatch {
  const key = aliasKey(sheetName);
  const aliased = aliases.get(key);
  if (aliased) {
    const p = index.products.find((x) => x.id === aliased);
    if (p) return { status: "MATCHED", source: "ALIAS", productId: p.id, candidates: [{ productId: p.id, code: p.code, name: p.name, unit: p.unit, score: 1 }], reason: null };
  }
  const identical = index.byKey.get(key) ?? [];
  if (identical.length === 1) {
    const p = identical[0];
    return { status: "MATCHED", source: "EXACT_NAME", productId: p.id, candidates: [{ productId: p.id, code: p.code, name: p.name, unit: p.unit, score: 1 }], reason: null };
  }
  const candidates = rankCandidates(index, sheetName);
  if (identical.length > 1) {
    return { status: "CHOOSE", source: null, productId: null, candidates, reason: `${identical.length} products have exactly this name, so pick the right one.` };
  }
  if (candidates.length === 0) return { status: "CHOOSE", source: null, productId: null, candidates, reason: "No similar product found. Search for it." };
  // A close name is only pre-selected when it cannot be a different item: the same kind of unit, and no extra words on a very short name
  // ("POTATOES KG" must not become "Mashed Potatoes/kg"; "CUCUMBER EACH" must not become a per-kg product).
  const wantUnit = unitFromName(sheetName);
  const sheetTokens = nameTokens(sheetName);
  const sheetSet = new Set(sheetTokens);
  const eligible = candidates.filter((c) => {
    if (c.score < BEST_GUESS_SCORE) return false;
    const haveUnit = unitFromName(c.name);
    if (wantUnit && haveUnit && wantUnit !== haveUnit) return false;
    const have = new Set(nameTokens(c.name));
    if (sheetTokens.length <= 2 && have.size > sheetTokens.length) return false;
    // More than two extra words usually means a different variant or brand.
    const extra = [...have].filter((t) => !sheetSet.has(t)).length;
    if (extra > 2) return false;
    // "10 X 500G" is a case of punnets, not one punnet.
    if (MULTIPACK.test(c.name) && !MULTIPACK.test(sheetName)) return false;
    return true;
  });
  if (eligible.length === 0) {
    return { status: "CHOOSE", source: null, productId: null, candidates, reason: "The closest product is not close enough to suggest." };
  }
  const top = eligible.filter((c) => c.score === eligible[0].score);
  // One clear leader, or a tie broken by the wording that matters: the same unit word first, then the shorter (plainer) name.
  const pick = [...top].sort((a, b) => Number(unitFromName(b.name) === wantUnit) - Number(unitFromName(a.name) === wantUnit) || a.name.length - b.name.length || a.code.localeCompare(b.code))[0];
  return {
    status: "SUGGESTED",
    source: "SIMILAR_NAME",
    productId: pick.productId,
    candidates: [pick, ...candidates.filter((c) => c.productId !== pick.productId)],
    reason: top.length > 1 ? "Several products fit equally well; the closest wording is pre-selected. Check it." : null,
  };
}

// ---------------------------------------------------------------------------
// Reading a sheet
// ---------------------------------------------------------------------------

export type SheetRow = { rowNumber: number; name: string; code: string | null; price: string };
export type SheetRowProblem = { rowNumber: number; message: string };

/** Header names the sheet reader recognises for each column. */
const NAME_HEADERS = /^(product|product[\s_]*name|item|item[\s_]*name|item\s*description|description|name)$/i;
const PRICE_HEADERS = /^(buying\s*cost(\s*\(\$\))?|nett?\s*cost|net\s*cost|unit\s*cost|unit\s*price|price|cost|selling\s*price|unit_price|unit_cost)$/i;
const CODE_HEADERS = /^(order\s*code|code|sheet_code|item\s*code|sku)$/i;

export type SheetColumns = { name: number; price: number; code: number | null };

export function detectSheetColumns(headers: readonly string[]): SheetColumns | null {
  const clean = headers.map((h) => (h ?? "").trim());
  const name = clean.findIndex((h) => NAME_HEADERS.test(h));
  const price = clean.findIndex((h) => PRICE_HEADERS.test(h));
  if (name < 0 || price < 0 || name === price) return null;
  const code = clean.findIndex((h, i) => i !== name && i !== price && CODE_HEADERS.test(h));
  return { name, price, code: code >= 0 ? code : null };
}

const PRICE = /^\d{1,10}(\.\d{1,4})?$/;
/** Prices below this are placeholders in the retail export (0 and 0.001), not real prices. */
export const MIN_REAL_PRICE = 0.01;

/**
 * Turns raw sheet rows into price rows. A row is skipped, with the reason
 * recorded, when it has no name, no usable price, a placeholder price, or
 * repeats an earlier name with a different price (never silently resolved).
 */
export function readSheetRows(rows: readonly (readonly string[])[], columns: SheetColumns): { rows: SheetRow[]; problems: SheetRowProblem[] } {
  const out: SheetRow[] = [];
  const problems: SheetRowProblem[] = [];
  const firstByKey = new Map<string, { price: string; rowNumber: number }>();
  rows.forEach((raw, i) => {
    const rowNumber = i + 1;
    if (raw.every((c) => (c ?? "").trim() === "")) return;
    const name = (raw[columns.name] ?? "").replace(/\s+/g, " ").trim();
    if (!name) return void problems.push({ rowNumber, message: "No item name." });
    const priceText = (raw[columns.price] ?? "").trim().replace(/,/g, "");
    if (!PRICE.test(priceText)) return void problems.push({ rowNumber, message: `${name}: "${raw[columns.price] ?? ""}" is not a price.` });
    if (Number(priceText) < MIN_REAL_PRICE) return void problems.push({ rowNumber, message: `${name}: price ${priceText} is a placeholder, not a real price. Left out.` });
    const key = aliasKey(name);
    const price = Number(priceText).toFixed(4);
    const earlier = firstByKey.get(key);
    if (earlier) {
      if (earlier.price !== price) problems.push({ rowNumber, message: `${name}: listed twice with different prices (rows ${earlier.rowNumber} and ${rowNumber}). Both left out; fix the sheet.` });
      else problems.push({ rowNumber, message: `${name}: listed twice with the same price. Counted once.` });
      if (earlier.price !== price) {
        const index = out.findIndex((r) => aliasKey(r.name) === key);
        if (index >= 0) out.splice(index, 1);
      }
      return;
    }
    firstByKey.set(key, { price, rowNumber });
    out.push({ rowNumber, name, code: columns.code !== null ? ((raw[columns.code] ?? "").trim() || null) : null, price });
  });
  return { rows: out, problems };
}

/**
 * The unit a cost is recorded in when the product has no selling unit yet,
 * read from wording in the name ("P/KG", "PNT", "EACH", "250G", "6S").
 * Returns null when the name does not say; the cost is then recorded in
 * EA (each), the commonest selling unit. A cost only ever applies to a line sold in the same
 * unit, so a wrong or unset unit can never mis-cost an order: it is reported
 * as a unit mismatch until a correct cost is added.
 */
export function unitFromName(name: string): string | null {
  const n = ` ${name.toUpperCase().replace(/\s+/g, " ")} `;
  if (/\b(PNT|PNTS|PTN|PNP|PUNNET|PUNNETS)\b/.test(n)) return "PNT";
  if (/\bBOX(ES)?\b/.test(n)) return "BOX";
  if (/\bTRAY\b/.test(n)) return "TRAY";
  if (/\bBAGS?\b/.test(n)) return "BAG";
  if (/\bBUNCH(ES)?\b/.test(n)) return "BUNCH";
  if (/(P\/KG|PER KG|\/KG|\bKGS?\b)/.test(n) && !/\d\s*KG/.test(n)) return "KG";
  if (/\b(EACH|EA)\b/.test(n)) return "EA";
  if (/\d\s*(G|KG|ML|L)\b|\b\d+\s*S\b|\bPACK\b|\bPKT\b/.test(n)) return "EA";
  return null;
}

/**
 * When a sheet row is not a certain match, the products that have actually been sold (or already carry a cost)
 * are the ones a person means. Among the close ones (>= BEST_GUESS_SCORE) that were sold, the clear best score
 * wins; a tie for best means a person must choose, and so does no close sold product.
 */
export function pickSoldCandidate(candidates: readonly Candidate[], soldProductIds: ReadonlySet<string>): Candidate | null {
  const close = candidates.filter((c) => c.score >= BEST_GUESS_SCORE && soldProductIds.has(c.productId)).sort((a, b) => b.score - a.score);
  if (close.length === 0) return null;
  if (close.length > 1 && close[1].score === close[0].score) return null;
  return close[0];
}
