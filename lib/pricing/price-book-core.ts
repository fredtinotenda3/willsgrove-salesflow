/**
 * Milestone 31 -- dual price-book reconciliation (pure, no database).
 *
 * Two books feed two different money fields and must never be mixed:
 *
 *   Selling Prices book  -> Selling price list (PriceListEntry) -> order line Unit Price
 *   Buying Costs book    -> Buying costs (ProductCost)          -> order line Unit Cost
 *
 * This module reads either book, validates every price as a decimal string
 * (never a binary float), and decides for each row which catalogue product
 * it prices, using a fixed hierarchy:
 *
 *   1. SAP item code          (the Buying Costs book is an SAP export: ItemCode)
 *   2. verified alias          (a sheet name a person confirmed earlier)
 *   3. exact canonical identity (same product once spelling, abbreviations,
 *                               fractions, units and word order are normalised)
 *   4. near identity            (same core product, but a detail is missing on
 *                               one side, or the catalogue unit contradicts the
 *                               price basis) -> a person must confirm
 *   5. nothing safe             -> unresolved, closest products offered
 *
 * Decision classes:
 *   HIGH   identity AND unit compatibility established -> may be applied automatically
 *   MEDIUM plausible, but a person must confirm before any price is written
 *   LOW    no safe product -> left unresolved (never priced by a guess)
 *
 * Product identity is attribute-based, not string similarity: variety words,
 * colours, grades, pack sizes, counts, multipacks, per-kg vs fixed pack and
 * fractions must agree. "Apples R/Gala 1Kg" never matches "Apples G/Smith 1Kg";
 * "Baby Corn 250G" never matches "Baby Corn 500G"; "Apples 1Kg" never matches
 * "Apples Each".
 *
 * Abbreviation expansion is deliberately a closed list, each entry backed by
 * evidence in the supplied workbooks and catalogue (see ABBREVIATIONS). An
 * abbreviation not on the list is kept as written, never guessed.
 */

// ---------------------------------------------------------------------------
// Decimal prices (strings, 4 decimal places; no float arithmetic)
// ---------------------------------------------------------------------------

export const PRICE_DECIMALS = 4;
/**
 * Below this a book price is a placeholder, not a price. Evidence: the selling
 * book carries 0.001 (8 rows), 0.01 (SIMPLY SALAD PACKS) and 0.021 (JACK FRUIT KG)
 * for lines the retailer no longer buys; no genuine fresh-produce price in
 * either book is below 0.05 except these.
 */
export const MIN_BOOK_PRICE = "0.05";
/**
 * A real-looking price below this is held for a person to confirm rather than
 * applied (COCONUT LOOSE /KG 0.091 in the selling book; sweets 0.05 in the
 * buying book). Nothing is changed, only confirmed.
 */
export const CONFIRM_BELOW_PRICE = "0.10";

const DECIMAL_TEXT = /^[+-]?(\d+)(?:\.(\d+))?$/;

function scaleOf(text: string): bigint | null {
  const m = DECIMAL_TEXT.exec(text);
  if (!m) return null;
  const neg = text.startsWith("-");
  const frac = (m[2] ?? "").padEnd(PRICE_DECIMALS + 1, "0");
  const head = BigInt(m[1]) * BigInt(10) ** BigInt(PRICE_DECIMALS) + BigInt(frac.slice(0, PRICE_DECIMALS));
  // Round half up on the 5th decimal.
  const rounded = Number(frac[PRICE_DECIMALS]) >= 5 ? head + BigInt(1) : head;
  return neg ? -rounded : rounded;
}

function formatScaled4(v: bigint): string {
  const neg = v < BigInt(0);
  const a = neg ? -v : v;
  const s = BigInt(10) ** BigInt(PRICE_DECIMALS);
  return `${neg ? "-" : ""}${a / s}.${(a % s).toString().padStart(PRICE_DECIMALS, "0")}`;
}

export type PriceCheck =
  | { ok: true; value: string; original: string; rounded: boolean }
  | { ok: false; reason: "MISSING" | "NOT_A_NUMBER" | "NEGATIVE" | "ZERO" | "PLACEHOLDER"; original: string };

/**
 * Turns a cell into a 4-decimal price string. A spreadsheet number is first
 * written with 15 significant digits (removes binary noise such as
 * 2.3010000000000002), then handled as decimal text.
 */
export function checkBookPrice(cell: unknown): PriceCheck {
  if (cell === null || cell === undefined) return { ok: false, reason: "MISSING", original: "" };
  let text: string;
  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) return { ok: false, reason: "NOT_A_NUMBER", original: String(cell) };
    text = Number(cell.toPrecision(15)).toString();
    if (/e/i.test(text)) text = cell.toFixed(10);
  } else {
    text = String(cell).trim().replace(/[$,\s]/g, "");
  }
  const original = typeof cell === "number" ? text : String(cell).trim();
  if (text === "") return { ok: false, reason: "MISSING", original };
  const scaled = scaleOf(text);
  if (scaled === null) return { ok: false, reason: "NOT_A_NUMBER", original };
  if (scaled < BigInt(0)) return { ok: false, reason: "NEGATIVE", original };
  if (scaled === BigInt(0)) return { ok: false, reason: "ZERO", original };
  if (scaled < (scaleOf(MIN_BOOK_PRICE) as bigint)) return { ok: false, reason: "PLACEHOLDER", original };
  const value = formatScaled4(scaled);
  const exact = scaleOf(text.replace(/^(\d+\.\d{0,4})\d*$/, "$1")) === scaled && !/\.\d{5,}/.test(text);
  return { ok: true, value, original, rounded: !exact };
}

export const PRICE_PROBLEM_TEXT: Record<Exclude<PriceCheck, { ok: true }>["reason"], string> = {
  MISSING: "no price in the book",
  NOT_A_NUMBER: "the price is not a number",
  NEGATIVE: "the price is negative",
  ZERO: "the price is zero",
  PLACEHOLDER: `the price is a placeholder (below ${MIN_BOOK_PRICE}), not a real price`,
};

/** a / b as a ratio scaled by 10^4, or null when b is zero. Used only for review flags, never for money. */
function ratio4(a: string, b: string): bigint | null {
  const x = scaleOf(a);
  const y = scaleOf(b);
  if (x === null || y === null || y === BigInt(0)) return null;
  return (x * BigInt(10_000)) / y;
}

// ---------------------------------------------------------------------------
// The two books
// ---------------------------------------------------------------------------

export type BookKind = "SELLING" | "BUYING";

export type BookLayout = {
  /** What the file looks like. GENERIC = a plain name + price sheet. */
  signature: "SELLING_BOOK" | "BUYING_BOOK" | "GENERIC";
  nameColumn: number;
  priceColumn: number;
  codeColumn: number | null;
  /** True only when the code column holds SAP item codes (the buying book's ItemCode). A retailer's order code is never a SAP code. */
  codeIsSap: boolean;
  headers: string[];
  /** Columns deliberately NOT read, with why (shown in the report). */
  ignoredColumns: { header: string; why: string }[];
};

const norm = (h: string) => h.trim().toLowerCase().replace(/[\s_]+/g, " ");

/**
 * Recognises the column layout from a header row. The buying book is an SAP
 * export (ItemCode, Description, ..., Avg_Selling_Price, Avg_Cost): only
 * Avg_Cost is ever read as a buying cost, and its Avg_Selling_Price column is
 * NEVER read -- selling prices come only from the selling book.
 */
export function detectBookLayout(headers: readonly string[]): BookLayout | null {
  const h = headers.map((x) => norm(x ?? ""));
  const find = (re: RegExp) => h.findIndex((x) => re.test(x));
  const itemCode = find(/^item ?code$/);
  const description = find(/^(description|item description|item name|product name|product|name|item)$/);
  const avgCost = find(/^avg cost$/);
  const avgSell = find(/^avg selling price$/);
  if (itemCode >= 0 && description >= 0 && avgCost >= 0) {
    return {
      signature: "BUYING_BOOK",
      nameColumn: description,
      priceColumn: avgCost,
      codeColumn: itemCode,
      codeIsSap: true,
      headers: [...headers],
      ignoredColumns: avgSell >= 0 ? [{ header: headers[avgSell], why: "an average selling price is not a buying cost and is never used for either price" }] : [],
    };
  }
  const orderCode = find(/^order ?code$/);
  const name = find(/^(name|description|item description|product|product name|item|item name)$/);
  const nettCost = find(/^nett? ?cost$/);
  const supplier = find(/^supplier$/);
  if (orderCode >= 0 && name >= 0 && nettCost >= 0 && supplier >= 0) {
    // The retail chain's own list: its "Nett Cost" is what the chain pays Willsgrove, i.e. Willsgrove's selling price.
    return { signature: "SELLING_BOOK", nameColumn: name, priceColumn: nettCost, codeColumn: orderCode, codeIsSap: false, headers: [...headers], ignoredColumns: [] };
  }
  const price = find(/^(buying cost( \(\$\))?|nett? cost|unit cost|unit price|price|cost|selling price)$/);
  if (name >= 0 && price >= 0 && name !== price) {
    const code = find(/^(order code|code|sheet code|item code|sku)$/);
    const sap = code >= 0 && /^(item code|code)$/.test(h[code]);
    return { signature: "GENERIC", nameColumn: name, priceColumn: price, codeColumn: code >= 0 ? code : null, codeIsSap: sap, headers: [...headers], ignoredColumns: [] };
  }
  return null;
}

/** A book may only be loaded into its own tab. Returns the reason it is refused, or null. */
export function wrongBookReason(layout: BookLayout, target: BookKind): string | null {
  if (target === "SELLING" && layout.signature === "BUYING_BOOK") return "This file is the Buying Costs book (SAP ItemCode / Avg_Cost). Buying costs can only be loaded into Buying costs, never into a selling price list.";
  if (target === "BUYING" && layout.signature === "SELLING_BOOK") return "This file is the Selling Prices book (Order Code / Supplier / Nett Cost). Selling prices can only be loaded into a selling price list, never into Buying costs.";
  return null;
}

export type BookRowStatus = "VALID" | "INVALID_PRICE" | "NO_DESCRIPTION" | "DUPLICATE_SAME_PRICE" | "DUPLICATE_CONFLICT";

export type BookRow = {
  /** The row number as the person sees it in the workbook. */
  rowNumber: number;
  code: string | null;
  name: string;
  rawPrice: string;
  price: string | null;
  status: BookRowStatus;
  problem: string | null;
  /** The price had more than 4 decimals and was rounded half-up. */
  rounded: boolean;
};

export type ReadBook = { layout: BookLayout; rows: BookRow[] };

/**
 * Reads the data rows of a book. Every non-empty row gets a status; nothing is
 * dropped silently. Duplicates are keyed by SAP code when the book carries SAP
 * codes (two different SAP items may legitimately share a description), else
 * by the written name: a repeat with the same price is counted once, a repeat
 * with a different price holds BOTH rows for a person to resolve.
 */
export function readBookRows(table: readonly { cells: readonly unknown[]; at: number }[], layout: BookLayout): BookRow[] {
  const out: BookRow[] = [];
  for (const { cells, at } of table) {
    if (cells.every((c) => c === null || c === undefined || String(c).trim() === "")) continue;
    const name = String(cells[layout.nameColumn] ?? "").replace(/\s+/g, " ").trim();
    const codeRaw = layout.codeColumn !== null ? String(cells[layout.codeColumn] ?? "").trim() : "";
    const code = codeRaw === "" ? null : codeRaw;
    const check = checkBookPrice(cells[layout.priceColumn]);
    const base = { rowNumber: at, code, name, rawPrice: check.original, rounded: check.ok ? check.rounded : false };
    if (!name) {
      out.push({ ...base, price: check.ok ? check.value : null, status: "NO_DESCRIPTION", problem: "the row has no description" });
      continue;
    }
    if (!check.ok) {
      out.push({ ...base, price: null, status: "INVALID_PRICE", problem: PRICE_PROBLEM_TEXT[check.reason] });
      continue;
    }
    out.push({ ...base, price: check.value, status: "VALID", problem: null });
  }
  const keyOf = (r: BookRow) => (layout.codeIsSap && r.code ? `CODE:${r.code}` : `NAME:${simpleKey(r.name)}`);
  const firstByKey = new Map<string, BookRow>();
  for (const r of out) {
    if (r.status !== "VALID") continue;
    const k = keyOf(r);
    const first = firstByKey.get(k);
    if (!first) {
      firstByKey.set(k, r);
      continue;
    }
    if (first.price === r.price) {
      r.status = "DUPLICATE_SAME_PRICE";
      r.problem = `repeats row ${first.rowNumber} with the same price; counted once`;
    } else {
      r.status = "DUPLICATE_CONFLICT";
      r.problem = `repeats row ${first.rowNumber} with a different price (${first.price} vs ${r.price}); both held for a person to resolve`;
      if (first.status === "VALID") {
        first.status = "DUPLICATE_CONFLICT";
        first.problem = `repeated at row ${r.rowNumber} with a different price (${first.price} vs ${r.price}); both held for a person to resolve`;
      }
    }
  }
  return out;
}

/** Case, spacing and punctuation insensitive form of a name. */
export function simpleKey(name: string): string {
  return name.toUpperCase().replace(/&/g, " AND ").replace(/[^A-Z0-9.]+/g, " ").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Normalisation: a description -> product attributes
// ---------------------------------------------------------------------------

export type Form = "PACK" | "BOX" | "NET" | "POC" | "BUNCH" | "HEAD" | "TRAY" | "EACH" | "BAG" | "CRATE" | "TUB";

export type Attrs = {
  /** Identity words (variety, item, colour, preparation, grade), sorted, unique. */
  core: string[];
  /** Fixed pack weight/volume in grams or millilitres ("1500G", "250G", "500ML"), or null. */
  size: string | null;
  /** Sold by the kilogram (P/KG, PER KG, /KG, a bare KG with no number). */
  perKg: boolean;
  /** "6S", "6's", "TWIN" -> number of pieces in the pack. */
  count: number | null;
  /** "8 X 1.5KG" -> "8x1500G". A case of packs, never one pack. */
  multipack: string | null;
  form: Form | null;
  /** HALF / QUARTER of the item. */
  fraction: "HALF" | "QUARTER" | null;
  /** Words that may be missing on one side without changing the product (LOCAL, ECON, IMPORTED, grades). */
  soft: string[];
  /** The canonical identity key: equal keys = same product. */
  key: string;
};

/**
 * Abbreviations and spellings, each backed by evidence in the supplied files.
 * Applied to the UPPER-CASE description before punctuation is removed, so
 * "R/G" and "G/S" are still recognisable. Each line: pattern, replacement, evidence.
 */
const ABBREVIATIONS: ReadonlyArray<readonly [RegExp, string, string]> = [
  // Apple varieties. Selling book uses R/G, G/S, G/D, T/R, CRISP PINK; catalogue uses R/Gala, Royal Gala, G/Smith, G.Smith, G/Del, Top Red, C/Pink, C. Pink.
  [/\bR\s*\/\s*GALA\b|\bROYAL\s+GALA\b|\bR\s*\/\s*G\b/g, " ROYALGALA ", "APPLES R/G P/KG (selling) ~ Apple Royal Gala Per Kg, Apples R/Gala 1.5Kg (catalogue)"],
  [/\bG\s*[./]\s*SMITH\b|\bGRANNY\s+SMITH\b|\bG\s*\/\s*S\b/g, " GRANNYSMITH ", "APPLES G/S P/KG (selling) ~ Apples G/Smith Per Kg, Apple G.Smith Per Kg (catalogue)"],
  [/\bG\s*\/\s*DEL\b|\bGOLDEN\s+DELICIOUS\b|\bG\s*\/\s*D\b/g, " GOLDENDELICIOUS ", "APPLES G/D P/KG (selling) ~ Apples G/Del Lse - Kg (catalogue)"],
  [/\bT\s*\/\s*R\b|\bTOP\s+RED\b/g, " TOPRED ", "APPLES T/R P/KG (selling) ~ Apple Top Red Per Kg (catalogue)"],
  [/\bC\s*[./]\s*PINK\b|\bCRISP\s+PINK\b/g, " CRISPPINK ", "APPLES CRISP PINK P/KG (selling) ~ Apples C/Pink Per Kg, Apple C. Pink Per Kg (catalogue)"],
  [/\bR\s*\/\s*SEEDLESS\b/g, " RED SEEDLESS ", "GRAPES RED SEEDLESS 500G (selling) ~ Grapes R/Seedless 500G Pnt (catalogue)"],
  [/\bW\s*\/\s*MELON\b|\bWATER\s+MELON\b/g, " WATERMELON ", "WATER MELON P/KG (selling) ~ Watermelon Per Kg (catalogue)"],
  [/\bPAW[\s-]*PAW\b/g, " PAWPAW ", "PAW-PAW KG (selling) ~ Paw Paw Kg (catalogue)"],
  [/\bGEM\s+SQUASH\b/g, " GEMSQUASH ", "GEM SQUASH /KG (selling) ~ Gemsquash Per Kg (catalogue)"],
  [/\bGRAPE\s+FRUITS?\b/g, " GRAPEFRUIT ", "GRAPE FRUITS P/KG (selling) ~ Grapefruit Per Kg (catalogue)"],
  [/\bBLUE\s+BERR(Y|IES)\b/g, " BLUEBERRY ", "BLUE BERRIES 500g (selling) ~ Blueberries 125G Pnt (catalogue)"],
  [/\bSWEET\s*CORN\b/g, " SWEETCORN ", "SWEETCORN 4s (selling) ~ Sweet Corn 4S Pnt (catalogue)"],
  [/\bPAK\s*-?\s*CHOI\b|\bPACK\s+CHOI\b/g, " PAKCHOI ", "CABBAGE:PACK CHOI-HEAD (selling) ~ Pak Choi Pkt (catalogue)"],
  [/\bEGG\s*PLANTS?\b/g, " BRINJAL ", "BRINJALS(EGG PLANT) PTN (selling) ~ Brinjals 500G (catalogue)"],
  [/\bTENDER\s*STE?O?M\b/g, " TENDERSTEM ", "BROCCOLI TENDERSTOM 150G (selling) ~ Tender Stem Broccoli Pkt (catalogue)"],
  [/\bM\s*\/\s*D(OW)?N\b|\bMARK\s*D(OWN)?\b|\bMARKDOWN\b/g, " MARKDOWN ", "Apples Markdown, Grapes Pnt - M/Dwn (buying, catalogue)"],
  [/\bE\s*\/\s*P\b/g, " EP ", "Apples Top Red E/P 1.5Kg (catalogue) -- grade mark, kept as written"],
  [/\bJ\s*\/\s*P(ACK)?\b/g, " JPACK ", "Pears Forelle J/Pack Box 9Kg (catalogue) -- pack grade, kept"],
  [/\bL\s*\/\s*S\b/g, " ", "POMEGRANATES L/S P/KG (selling) -- size grade with no catalogue counterpart; dropped as noise"],
  [/\bAFR\s*\/\s*RED\b/g, " AFRRED ", "Apples Afr/Red (catalogue)"],
  [/\bC\s*\/\s*RED\b/g, " CRED ", "Apples C/Red (catalogue) -- kept as written, no evidence of meaning"],
  [/\b(?:CHERRY\s+TOMATO(?:E?S)?\s+)?ROMANITA\b/g, " CHERRY TOMATO ROMANITA ", "CHERRY TOMATO ROMANITA 400G and ROMANITA 200G (selling) ~ Cherry Tomatoes Romanita 200G/400G (catalogue)"],
  [/\bKIWI(?:\s+FRUITS?)?\b/g, " KIWI FRUIT ", "Kiwi Per Kg (0011) and Kiwi Fruits Kg (0736) are both in the catalogue; KIWI-PNT 500G and KIWI FRUIT PNT 300G (selling)"],
  [/\bDRAGON\s*FRUITS?\b/g, " DRAGONFRUIT ", "DRAGON FRUIT /KG (selling) ~ Dragon Fruit Kgs and Dragonfruit Pnt 500g (catalogue)"],
  [/\bGROUND\s*NUTS?\b/g, " GROUNDNUT ", "GROUND NUTS FRESH /KG (selling) ~ Fresh Groundnuts/Kg (catalogue)"],
  [/\bFARMERS?\s+SELECTION\b/g, " FARM SELECTION ", "FARMERS SELECTION 400G (selling, 2.501, same price as CHEFS MIX/PEA MEDLEY 400G) ~ Fresh - Farm Selection 400G Satchet (catalogue)"],
];

/** Word-level spellings and plurals (evidence in the comment of each). */
const SPELLINGS: Record<string, string> = {
  BROCCOLLI: "BROCCOLI", // BROCCOLLI 300G pnt (selling)
  FORRELLE: "FORELLE", // PEARS FORRELLE (selling) ~ Pears Forelle (catalogue)
  PACKMAN: "PACKHAM", // Pears Packman 1.5Kg Pkt (catalogue/buying) ~ PEARS PACKHAM (selling)
  SPINCH: "SPINACH", // CHOPPED SPINCH 300G (selling)
  CHINESSE: "CHINESE", // Chinesse Cabbage Heads (catalogue)
  OYESTER: "OYSTER", // Mushroom - Oyester 200G (catalogue)
  GERKIN: "GHERKIN", // GERKINS 300G (selling) ~ Gherkins 300g pnt (catalogue)
  GERKINS: "GHERKIN",
  HUBBARB: "HUBARD", // HUBBARB SQUASH P/KG (selling) ~ Hubard Squash Kg (catalogue)
  HUBBARD: "HUBARD",
  BOUKCHOY: "BOKCHOY",
  KUMQUATS: "KUMQUAT",
  PATTIPANS: "PATTIPAN",
  LITCHES: "LITCHI", // LITCHES P/KG (selling) ~ Litches Kg, Litchies Pnt 500G (catalogue)
  LITCHIES: "LITCHI",
  NAARTJES: "NAARTJIE", // Naartjes 6's Pnt / Naartjies Kg (catalogue)
  NAARTJIES: "NAARTJIE",
  TOMATOE: "TOMATO",
  TOMATOES: "TOMATO",
  POTATOES: "POTATO",
  MANGOES: "MANGO",
  CHILLIES: "CHILLI",
  CHILLIS: "CHILLI",
  CHERRIES: "CHERRY",
  BERRIES: "BERRY",
  STRAWBERRIES: "STRAWBERRY",
  BLUEBERRIES: "BLUEBERRY",
  GOOSEBERRIES: "GOOSEBERRY",
  PEACHES: "PEACH",
  PERSIMONS: "PERSIMMON",
  PERSIMMONS: "PERSIMMON",
  MEALIES: "MEALIE",
  VEGGIES: "VEG",
  VEGETABLES: "VEG",
  VEGETABLE: "VEG",
  BRUSSELS: "BRUSSEL",
  SPROUTS: "SPROUT",
  CABBAGES: "CABBAGE",
  GEMS: "GEM",
  KIDZ: "KIDS",
  CORRIANDER: "CORIANDER",
  PIECES: "PIECE",
  PURPOSES: "PURPOSE",
  FRUITS: "FRUIT",
};

/** Words that say how the item is packed. A pack word never changes which product it is, except BOX/NET/POC/etc. which are their own units. */
const FORM_WORDS: Record<string, Form> = {
  PNT: "PACK", PNTS: "PACK", PTN: "PACK", PUNNET: "PACK", PUNNETS: "PACK", PUN: "PACK",
  PKT: "PACK", PKTS: "PACK", PKS: "PACK", PACK: "PACK", PACKS: "PACK", PACKET: "PACK", PACKETS: "PACK", PAC: "PACK", PKG: "PACK",
  SATCHET: "PACK", SACHET: "PACK", PILLOW: "PACK",
  TUB: "TUB",
  BOX: "BOX", BOXES: "BOX",
  CRATE: "CRATE",
  NET: "NET", NETS: "NET",
  POC: "POC", POCKET: "POC", POCKETS: "POC",
  BUNCH: "BUNCH", BUNCHES: "BUNCH", BNC: "BUNCH",
  HEAD: "HEAD", HEADS: "HEAD",
  TRAY: "TRAY", TRAYS: "TRAY",
  EACH: "EACH", EA: "EACH",
  BAG: "BAG", BAGS: "BAG",
};

/** Words with no bearing on identity (retailer tags, filler). PNP = Pick n Pay, TM = TM Pick n Pay: the chain's own tags. */
const NOISE = new Set(["THE", "OF", "AND", "A", "WITH", "P", "PER", "LSE", "LOOSE", "PNP", "TM", "PCS", "PC", "GR", "NO", "X"]);

/** Words that may appear on one side only without making it a different product (a person still confirms). */
const SOFT = new Set(["LOCAL", "ECON", "ECONO", "ECONOMY", "IMPORTED", "IMP", "IMPORT", "FRESH", "C1", "MK4", "MK6", "EP", "JPACK", "SELECTED", "GENERIC", "LARGE"]);
const SOFT_FOLD: Record<string, string> = { ECONO: "ECON", ECONOMY: "ECON", IMP: "IMPORTED", IMPORT: "IMPORTED" };

/** Plural to singular for ordinary words; keeps words that only look plural. */
function singular(t: string): string {
  if (t.length <= 3) return t;
  if (/(SS|US|IS|OS)$/.test(t)) return t;
  if (t.endsWith("IES")) return `${t.slice(0, -3)}Y`;
  if (/(CH|SH|X)ES$/.test(t)) return t.slice(0, -2);
  if (t.endsWith("OES")) return t.slice(0, -2);
  if (t.endsWith("S")) return t.slice(0, -1);
  return t;
}

const UNIT_GRAMS: Record<string, { mult: number; base: "G" | "ML" }> = {
  KG: { mult: 1000, base: "G" }, KGS: { mult: 1000, base: "G" }, KILO: { mult: 1000, base: "G" }, KILOS: { mult: 1000, base: "G" },
  G: { mult: 1, base: "G" }, GR: { mult: 1, base: "G" }, GRM: { mult: 1, base: "G" }, GRAMS: { mult: 1, base: "G" }, GRAM: { mult: 1, base: "G" },
  ML: { mult: 1, base: "ML" }, MLS: { mult: 1, base: "ML" },
  L: { mult: 1000, base: "ML" }, LT: { mult: 1000, base: "ML" }, LTR: { mult: 1000, base: "ML" }, LITRE: { mult: 1000, base: "ML" }, LITRES: { mult: 1000, base: "ML" },
};

function sizeToken(amount: string, unit: string): string | null {
  const u = UNIT_GRAMS[unit];
  if (!u) return null;
  // amount * mult with decimal text only (amounts have at most 3 decimals here).
  const [i, f = ""] = amount.split(".");
  const milli = BigInt(i) * BigInt(1000) + BigInt(f.padEnd(3, "0").slice(0, 3));
  const total = (milli * BigInt(u.mult)) / BigInt(1000);
  return `${total}${u.base}`;
}

const SIZE_RE = /(\d+(?:\.\d+)?)\s*(KGS?|KILOS?|GRAMS?|GRM|GR|G|MLS?|LITRES?|LTR|LT|L)\b/g;

export function describe(name: string): Attrs {
  let s = ` ${name.toUpperCase()} `;
  s = s.replace(/½/g, " 1/2 ").replace(/¼/g, " 1/4 ");
  // Multipacks first: "8 X 1.5KG", "10X500G", "12 X 1Kg", "400GX 18", "200Gx26", "500G X 2", "4 x500gpnts".
  let multipack: string | null = null;
  s = s.replace(/(\d+)\s*[X*]\s*(\d+(?:\.\d+)?)\s*(KGS?|G|GR|ML|L)(?=\b|[A-Z])/g, (_m, n: string, a: string, u: string) => {
    multipack = `${n}x${sizeToken(a, u) ?? `${a}${u}`}`;
    return " ";
  });
  s = s.replace(/(\d+(?:\.\d+)?)\s*(KGS?|G|GR|ML|L)\s*[X*]\s*(\d+)\b/g, (_m, a: string, u: string, n: string) => {
    multipack = `${n}x${sizeToken(a, u) ?? `${a}${u}`}`;
    return " ";
  });
  // Fractions: 1/2, ONE HALF, HALF -> HALF; 1/4, QUARTER -> QUARTER.
  let fraction: Attrs["fraction"] = null;
  if (/(^|[^\d])1\s*\/\s*2([^\d]|$)|\bONE\s+HALF\b|\bHALF\b/.test(s)) fraction = "HALF";
  else if (/(^|[^\d])1\s*\/\s*4([^\d]|$)|\bQUARTER\b/.test(s)) fraction = "QUARTER";
  s = s.replace(/(^|[^\d])1\s*\/\s*[24](?=[^\d]|$)/g, "$1 ").replace(/\bONE\s+HALF\b|\bHALF\b|\bQUARTER\b/g, " ");
  // Per-kg wording: P/KG, PER KG, PERKG, /KG, KG with no number in front, "- Kg", "Kgs".
  let perKg = false;
  s = s.replace(/\bP\s*\/\s*KGS?\b|\bPER\s*KGS?\b|\bPERKG\b|\/\s*KGS?\b/g, () => {
    perKg = true;
    return " ";
  });
  for (const [re, to] of ABBREVIATIONS) s = s.replace(re, to);
  // Counts: "6S", "6'S", "6 'S", "2s", "TWIN" (2).
  let count: number | null = null;
  s = s.replace(/\b(\d+)\s*'?\s*S\b/g, (_m, n: string) => {
    count = Number(n);
    return " ";
  });
  // Possessive "CHEF'S" -> "CHEFS" (folded to CHEF below), so the apostrophe never leaves a stray "S".
  s = s.replace(/([A-Z])\s*['`]\s*S\b/g, "$1S");
  if (/\bTWIN\b/.test(s)) {
    count = 2;
    s = s.replace(/\bTWIN\b/g, " ");
  }
  // Fixed sizes.
  let size: string | null = null;
  s = s.replace(SIZE_RE, (_m, a: string, u: string) => {
    const t = sizeToken(a, u);
    if (t && !size) size = t;
    return " ";
  });
  // A bare KG (no number) means per kg.
  s = s.replace(/\bKGS?\b|\bKILOS?\b/g, () => {
    perKg = true;
    return " ";
  });
  const words = s.replace(/&/g, " ").replace(/[^A-Z0-9]+/g, " ").split(" ").filter(Boolean);
  const core = new Set<string>();
  const soft = new Set<string>();
  let form: Form | null = null;
  for (const raw of words) {
    if (/^\d+$/.test(raw)) continue; // a stray number with no unit carries no identity we can trust
    if (NOISE.has(raw)) continue;
    const f = FORM_WORDS[raw];
    if (f) {
      // The most specific pack word wins: a BOX of punnets is a BOX.
      if (!form || form === "PACK" || form === "EACH") form = f;
      continue;
    }
    if (SOFT.has(raw)) {
      soft.add(SOFT_FOLD[raw] ?? raw);
      continue;
    }
    const spelled = SPELLINGS[raw] ?? raw;
    const w = SPELLINGS[singular(spelled)] ?? singular(spelled);
    if (NOISE.has(w)) continue;
    core.add(w);
  }
  const coreList = [...core].sort();
  const softList = [...soft].sort();
  const key = [coreList.join(" "), size ?? "-", perKg ? "PERKG" : "-", count ?? "-", multipack ?? "-", fraction ?? "-", softList.join(" ") || "-", formFamily(form)].join("|");
  return { core: coreList, size, perKg, count, multipack, form, fraction, soft: softList, key };
}

/** Pack, punnet, packet, sachet and tub are one family: one of the product's own packs. EACH (a single piece) is its own. */
function formFamily(form: Form | null): string {
  if (!form || form === "PACK" || form === "TUB") return "PACK";
  return form;
}

// ---------------------------------------------------------------------------
// Unit validation: does the catalogue unit fit what the book price is per?
// ---------------------------------------------------------------------------

export type PriceBasis = "KG" | "PACK" | "BOX" | "UNSTATED";

/** What one unit of the price is, as far as the wording says. UNSTATED: the name gives no basis ("Thyme", "Tsunga"). */
export function priceBasis(a: Attrs): PriceBasis {
  if (a.multipack || a.form === "BOX" || a.form === "CRATE") return "BOX";
  if (a.perKg && !a.size) return "KG";
  if (a.size || a.count !== null || a.form !== null || a.fraction !== null) return "PACK";
  return "UNSTATED";
}

const PACK_UNITS = new Set(["EA", "EACH", "PCS", "PKT", "PNT", "PAC", "PACK", "PTN", "POC", "BNC", "NET", "BAG", "BUNCH", "TRAY", "HEAD", "TUB"]);

/** Milestone 33: the kind of a unit code -- KG, BOX (box/crate), PACK (one item/pack of any name), or the code itself. */
export function unitKind(unit: string | null | undefined): string {
  const u = (unit ?? "").trim().toUpperCase();
  return u === "KG" ? "KG" : u === "BOX" || u === "CRATE" ? "BOX" : PACK_UNITS.has(u) ? "PACK" : u;
}

export type UnitCheck = { ok: true; note: string | null } | { ok: false; reason: string };

/**
 * A price applies to an order line in the product's own unit, so the book's
 * price basis must fit that unit. A 1 KG pack priced per pack fits a KG unit
 * exactly (price per pack = price per kg); a 1.5 KG pack does not.
 */
export function checkUnit(book: Attrs, product: Attrs, productUnit: string | null): UnitCheck {
  const unit = (productUnit ?? "").trim().toUpperCase();
  if (!unit) return { ok: false, reason: "the product has no unit of measure yet" };
  const basis = priceBasis(book);
  const unitKind = unit === "KG" ? "KG" : unit === "BOX" || unit === "CRATE" ? "BOX" : PACK_UNITS.has(unit) ? "PACK" : unit;
  if (basis === unitKind) return { ok: true, note: null };
  if (basis === "UNSTATED") return { ok: true, note: `the description does not say what the price is per; the product's unit ${unit} is used` };
  // A box or crate sold as one item ("Bananas Crate 18Kg", unit EA): one each is one box.
  if (basis === "BOX" && (unit === "EA" || unit === "EACH") && (product.form === "BOX" || product.form === "CRATE" || product.multipack !== null)) return { ok: true, note: "one box/crate counted as one each" };
  if (basis === "PACK" && unitKind === "KG") {
    const packSize = book.size ?? product.size;
    if (packSize === "1000G") return { ok: true, note: "1 KG pack on a KG unit: price per pack equals price per kg" };
    return { ok: false, reason: `the book prices one ${packSize ? `${grams(packSize)} pack` : "pack/item"}, but the product's unit is KG` };
  }
  if (basis === "KG") return { ok: false, reason: `the book prices per kg, but the product's unit is ${unit}` };
  if (basis === "BOX") return { ok: false, reason: `the book prices a box/case, but the product's unit is ${unit}` };
  return { ok: false, reason: `the book prices one pack/item, but the product's unit is ${unit}` };
}

const grams = (t: string) => (t.endsWith("ML") ? t : Number(t.slice(0, -1)) >= 1000 ? `${Number(t.slice(0, -1)) / 1000} KG` : `${t.slice(0, -1)} G`);

// ---------------------------------------------------------------------------
// Comparing a book row with a catalogue product
// ---------------------------------------------------------------------------

export type Closeness =
  | { level: "SAME"; notes: string[] }
  | { level: "NEAR"; differences: string[] }
  | { level: "DIFFERENT"; conflicts: string[] };

const setEq = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * SAME: every identity attribute agrees (pack words within one family are the same).
 * NEAR: the core product agrees and nothing contradicts, but a detail is stated on one side only, or a 1 KG pack is compared with a per-kg price.
 * DIFFERENT: any contradiction (variety, colour, size, count, multipack, fraction, per-kg vs another fixed size, markdown...).
 */
export function compare(book: Attrs, product: Attrs): Closeness {
  const conflicts: string[] = [];
  const differences: string[] = [];
  if (!setEq(book.core, product.core)) {
    const extraBook = book.core.filter((w) => !product.core.includes(w));
    const extraProduct = product.core.filter((w) => !book.core.includes(w));
    conflicts.push(`different words: ${[...extraBook.map((w) => `+${w}`), ...extraProduct.map((w) => `-${w}`)].join(" ")}`);
  }
  if (book.multipack !== product.multipack) conflicts.push(`case/multipack ${book.multipack ?? "none"} vs ${product.multipack ?? "none"}`);
  if (book.fraction !== product.fraction) conflicts.push(`${book.fraction ?? "whole"} vs ${product.fraction ?? "whole"}`);
  if (book.count !== null && product.count !== null && book.count !== product.count) conflicts.push(`${book.count} pieces vs ${product.count} pieces`);
  else if (book.count !== product.count) differences.push(`piece count stated on one side only (${book.count ?? product.count})`);
  // Size and per-kg.
  if (book.size && product.size) {
    if (book.size !== product.size) conflicts.push(`size ${grams(book.size)} vs ${grams(product.size)}`);
  } else if (book.size || product.size) {
    const sized = book.size ?? product.size!;
    const otherPerKg = book.size ? product.perKg : book.perKg;
    if (otherPerKg) {
      if (sized === "1000G") differences.push("1 KG pack vs per-kg price");
      else conflicts.push(`fixed ${grams(sized)} pack vs per-kg`);
    } else differences.push(`size ${grams(sized)} stated on one side only`);
  } else if (book.perKg !== product.perKg) {
    differences.push(book.perKg ? "book says per kg, product name does not" : "product is per kg, book does not say");
  }
  // A single piece ("EACH") cannot be a fixed-weight pack, a count pack or a case.
  const each = book.form === "EACH" ? product : product.form === "EACH" ? book : null;
  if (each && each.form !== "EACH" && (each.size || each.count !== null || each.multipack)) conflicts.push("a single piece (EACH) vs a weighed/counted pack");
  const fa = formFamily(book.form);
  const fb = formFamily(product.form);
  if (fa !== fb) {
    const soft = new Set(["PACK", "EACH", "HEAD"]);
    if (book.form === null && fb === "EACH") {
      // "Oranges" vs "Oranges Each": the book did not say a single piece.
      differences.push("product is a single piece (EACH), book does not say");
    } else if (book.form === null || product.form === null) differences.push(`pack ${book.form ?? product.form} stated on one side only`);
    else if (soft.has(fa) && soft.has(fb)) differences.push(`pack ${book.form} vs ${product.form}`);
    else conflicts.push(`pack ${book.form} vs ${product.form}`);
  }
  if (!setEq(book.soft, product.soft)) differences.push(`grade/origin ${book.soft.join(" ") || "none"} vs ${product.soft.join(" ") || "none"}`);
  if (conflicts.length > 0) return { level: "DIFFERENT", conflicts };
  if (differences.length > 0) return { level: "NEAR", differences };
  return { level: "SAME", notes: [] };
}

// ---------------------------------------------------------------------------
// Matching one row
// ---------------------------------------------------------------------------

export type CatalogueProduct = { id: string; code: string; name: string; unit: string | null };

export type IndexedProduct = CatalogueProduct & { attrs: Attrs };

export type CatalogueIndex = {
  products: readonly IndexedProduct[];
  byCode: Map<string, IndexedProduct>;
  byKey: Map<string, IndexedProduct[]>;
  byCore: Map<string, IndexedProduct[]>;
  byWord: Map<string, IndexedProduct[]>;
};

export function indexCatalogue(products: readonly CatalogueProduct[]): CatalogueIndex {
  const indexed = products.map((p) => ({ ...p, attrs: describe(p.name) }));
  const byCode = new Map<string, IndexedProduct>();
  const byKey = new Map<string, IndexedProduct[]>();
  const byCore = new Map<string, IndexedProduct[]>();
  const byWord = new Map<string, IndexedProduct[]>();
  const push = (m: Map<string, IndexedProduct[]>, k: string, p: IndexedProduct) => {
    const l = m.get(k);
    if (l) l.push(p);
    else m.set(k, [p]);
  };
  for (const p of indexed) {
    byCode.set(p.code, p);
    push(byKey, p.attrs.key, p);
    push(byCore, p.attrs.core.join(" "), p);
    for (const w of p.attrs.core) push(byWord, w, p);
  }
  return { products: indexed, byCode, byKey, byCore, byWord };
}

export type Confidence = "HIGH" | "MEDIUM" | "LOW";
export type MatchMethod = "SAP_CODE" | "ALIAS" | "EXACT_IDENTITY" | "NEAR_IDENTITY" | "NONE";

export type Suggestion = { productId: string; code: string; name: string; unit: string | null; why: string };

export type RowMatch = {
  confidence: Confidence;
  method: MatchMethod;
  /** The product this row prices (HIGH: applied; MEDIUM: proposed, needs a person). */
  product: CatalogueProduct | null;
  /**
   * Catalogue duplicates: other SAP items whose description is the SAME product
   * (identical canonical identity and a fitting unit). Selling prices only.
   */
  equivalents: CatalogueProduct[];
  /** Other products a person could choose from (MEDIUM/LOW). */
  suggestions: Suggestion[];
  /** Why the row is not HIGH, or notes on a HIGH match. */
  reasons: string[];
  unit: UnitCheck | null;
};

const plain = (p: IndexedProduct): CatalogueProduct => ({ id: p.id, code: p.code, name: p.name, unit: p.unit });
const suggestion = (p: IndexedProduct, why: string): Suggestion => ({ productId: p.id, code: p.code, name: p.name, unit: p.unit, why });

/** A deterministic order among equally good products: the plainest name, then the lowest code. */
const byPlainness = (a: IndexedProduct, b: IndexedProduct) => a.name.replace(/\s+/g, " ").trim().length - b.name.replace(/\s+/g, " ").trim().length || a.code.localeCompare(b.code);

function looseSuggestions(index: CatalogueIndex, book: Attrs, exclude: ReadonlySet<string>, limit = 4): Suggestion[] {
  // Products sharing the rarest identity word, ranked by shared words. Display only -- never applied without a person.
  const counts = new Map<IndexedProduct, number>();
  for (const w of book.core) for (const p of index.byWord.get(w) ?? []) counts.set(p, (counts.get(p) ?? 0) + 1);
  return [...counts.entries()]
    .filter(([p, n]) => !exclude.has(p.id) && n >= Math.max(1, Math.ceil(book.core.length / 2)))
    .map(([p, n]) => ({ p, score: n / (book.core.length + p.attrs.core.length - n) }))
    .sort((a, b) => b.score - a.score || byPlainness(a.p, b.p))
    .slice(0, limit)
    .map(({ p }) => {
      const c = compare(book, p.attrs);
      return suggestion(p, c.level === "DIFFERENT" ? c.conflicts.join("; ") : c.level === "NEAR" ? c.differences.join("; ") : "same description");
    });
}

export type MatchOptions = {
  /** The row's code is a SAP item code (buying book). */
  codeIsSap: boolean;
  /** Selling: catalogue duplicates of the same product get the price too. Buying: never (each SAP item has its own cost). */
  allowEquivalents: boolean;
  /** Names a person confirmed in the M31 import (verified): simpleKey(sheet name) -> product id. */
  aliases?: ReadonlyMap<string, string>;
  /**
   * Names remembered before M31. The M20 import saved a name for EVERY row it
   * applied, including fuzzy suggestions it had pre-ticked, so these are not
   * evidence of a person's review: they may only PROPOSE a product (MEDIUM),
   * never apply one.
   */
  legacyAliases?: ReadonlyMap<string, string>;
};

/**
 * Decides one book row. Never returns a HIGH match unless both identity and
 * unit compatibility are established.
 */
export function matchRow(index: CatalogueIndex, row: { code: string | null; name: string }, opts: MatchOptions): RowMatch {
  const book = describe(row.name);
  // 1. SAP item code.
  if (opts.codeIsSap && row.code) {
    const p = index.byCode.get(row.code);
    if (!p) {
      return { confidence: "LOW", method: "NONE", product: null, equivalents: [], suggestions: [], reasons: [`SAP code ${row.code} is not in the product catalogue; a SAP-coded price is never moved to a different SAP item by its description`], unit: null };
    }
    const c = compare(book, p.attrs);
    const sameText = simpleKey(row.name) === simpleKey(p.name);
    const unit = checkUnit(p.attrs, p.attrs, p.unit);
    if (!sameText && c.level === "DIFFERENT") {
      return { confidence: "MEDIUM", method: "SAP_CODE", product: plain(p), equivalents: [], suggestions: [], reasons: [`SAP code ${row.code} matches, but the book's description "${row.name}" disagrees with the catalogue's "${p.name}" (${c.conflicts.join("; ")})`], unit };
    }
    if (!unit.ok) return { confidence: "MEDIUM", method: "SAP_CODE", product: plain(p), equivalents: [], suggestions: [], reasons: [`unit check: ${unit.reason}`], unit };
    return { confidence: "HIGH", method: "SAP_CODE", product: plain(p), equivalents: [], suggestions: [], reasons: unit.note ? [unit.note] : [], unit };
  }
  // 2. Verified alias (re-checked: an alias can never override a contradiction).
  const aliasId = opts.aliases?.get(simpleKey(row.name));
  if (aliasId) {
    const p = index.products.find((x) => x.id === aliasId);
    if (p) {
      const c = compare(book, p.attrs);
      const unit = checkUnit(book, p.attrs, p.unit);
      if (c.level === "DIFFERENT") return { confidence: "MEDIUM", method: "ALIAS", product: plain(p), equivalents: [], suggestions: [], reasons: [`confirmed earlier, but the descriptions contradict each other (${c.conflicts.join("; ")}): check it`], unit };
      if (!unit.ok) return { confidence: "MEDIUM", method: "ALIAS", product: plain(p), equivalents: [], suggestions: [], reasons: [`unit check: ${unit.reason}`], unit };
      return { confidence: "HIGH", method: "ALIAS", product: plain(p), equivalents: [], suggestions: [], reasons: ["confirmed by a person earlier", ...(unit.note ? [unit.note] : [])], unit };
    }
  }
  const legacyId = opts.legacyAliases?.get(simpleKey(row.name));
  const legacy = legacyId ? (index.products.find((x) => x.id === legacyId) ?? null) : null;
  const result = matchByDescription(index, book, opts);
  if (!legacy || result.product?.id === legacy.id || result.equivalents.some((e) => e.id === legacy.id)) {
    if (legacy && result.confidence === "HIGH") result.reasons.push("also remembered from an earlier import");
    return result;
  }
  // An unverified earlier name points somewhere else (or the description alone found nothing): a person decides.
  const c = compare(book, legacy.attrs);
  const unit = checkUnit(book, legacy.attrs, legacy.unit);
  return {
    confidence: "MEDIUM",
    method: "ALIAS",
    product: plain(legacy),
    equivalents: [],
    suggestions: [...(result.product ? [suggestion(index.products.find((x) => x.id === result.product!.id)!, `matched by description (${result.confidence.toLowerCase()})`)] : []), ...result.suggestions].slice(0, 5),
    reasons: [
      "remembered from an import before M31, which saved unreviewed suggestions too: confirm it",
      ...(c.level === "DIFFERENT" ? [`the descriptions contradict each other (${c.conflicts.join("; ")})`] : c.level === "NEAR" ? [`not identical: ${c.differences.join("; ")}`] : []),
      ...(result.product ? [`the description matches ${result.product.name} (${result.product.code}) instead`] : []),
      ...(unit.ok ? [] : [`unit check: ${unit.reason}`]),
    ],
    unit,
  };
}

/** Tiers 3-5: matching by the description alone. */
function matchByDescription(index: CatalogueIndex, book: Attrs, opts: MatchOptions): RowMatch {
  // 3. Exact canonical identity.
  const same = (index.byKey.get(book.key) ?? []).filter((p) => compare(book, p.attrs).level === "SAME");
  if (same.length > 0) {
    const ordered = [...same].sort(byPlainness);
    const fits = ordered.filter((p) => checkUnit(book, p.attrs, p.unit).ok);
    if (fits.length > 0) {
      const primary = fits[0];
      const unit = checkUnit(book, primary.attrs, primary.unit);
      const equivalents = opts.allowEquivalents ? fits.slice(1).map(plain) : [];
      const reasons: string[] = [];
      if (unit.ok && unit.note) reasons.push(unit.note);
      if (fits.length > 1 && !opts.allowEquivalents) {
        return { confidence: "MEDIUM", method: "EXACT_IDENTITY", product: plain(primary), equivalents: [], suggestions: fits.slice(1).map((p) => suggestion(p, "same description, different SAP item")), reasons: [`${fits.length} catalogue items have this description; choose the one this cost belongs to`], unit };
      }
      if (equivalents.length > 0) reasons.push(`catalogue duplicates (same product, other SAP items) also get this price: ${equivalents.map((e) => e.code).join(", ")}`);
      const misfits = ordered.filter((p) => !checkUnit(book, p.attrs, p.unit).ok);
      if (misfits.length > 0) reasons.push(`not applied to ${misfits.map((p) => `${p.code} (unit ${p.unit ?? "none"})`).join(", ")}: unit does not fit`);
      return { confidence: "HIGH", method: "EXACT_IDENTITY", product: plain(primary), equivalents, suggestions: [], reasons, unit };
    }
    const p = ordered[0];
    const unit = checkUnit(book, p.attrs, p.unit);
    return { confidence: "MEDIUM", method: "EXACT_IDENTITY", product: plain(p), equivalents: [], suggestions: ordered.slice(1).map((x) => suggestion(x, "same description")), reasons: [`same description, but unit check: ${unit.ok ? "" : unit.reason}`], unit };
  }
  // 4. Near identity: same core product, a detail missing on one side. Always a person's decision.
  const sameCore = index.byCore.get(book.core.join(" ")) ?? [];
  const near = sameCore
    .map((p) => ({ p, c: compare(book, p.attrs) }))
    .filter((x): x is { p: IndexedProduct; c: Extract<Closeness, { level: "NEAR" }> } => x.c.level === "NEAR")
    .sort((a, b) => a.c.differences.length - b.c.differences.length || byPlainness(a.p, b.p));
  if (near.length > 0) {
    const best = near.filter((x) => x.c.differences.length === near[0].c.differences.length);
    const top = best[0];
    const unit = checkUnit(book, top.p.attrs, top.p.unit);
    const reasons = [`not identical: ${top.c.differences.join("; ")}`];
    if (best.length > 1) reasons.push(`${best.length} products fit equally well; a person must choose`);
    if (!unit.ok) reasons.push(`unit check: ${unit.reason}`);
    return {
      confidence: "MEDIUM",
      method: "NEAR_IDENTITY",
      product: best.length === 1 ? plain(top.p) : null,
      equivalents: [],
      suggestions: near.slice(0, 5).map((x) => suggestion(x.p, x.c.differences.join("; "))),
      reasons,
      unit: best.length === 1 ? unit : null,
    };
  }
  // 5. Nothing safe.
  const suggestions = looseSuggestions(index, book, new Set());
  return { confidence: "LOW", method: "NONE", product: null, equivalents: [], suggestions, reasons: [suggestions.length ? "no catalogue product is the same item; closest shown for a person to decide" : "no similar catalogue product"], unit: null };
}

// ---------------------------------------------------------------------------
// Reconciling a whole book
// ---------------------------------------------------------------------------

export type RowOutcome =
  | "APPLY" // HIGH: price may be written
  | "CONFIRM" // MEDIUM: a person must confirm
  | "UNRESOLVED" // LOW
  | "INVALID" // bad price / no description
  | "DUPLICATE" // same row twice, same price: counted once
  | "CONFLICT"; // two rows disagree (same row twice with different prices, or two rows price the same product)

export type ReconciledRow = BookRow & {
  outcome: RowOutcome;
  match: RowMatch | null;
  /** Review flags that do not block (e.g. selling below cost). */
  flags: string[];
};

export function reconcileBook(rows: readonly BookRow[], index: CatalogueIndex, opts: MatchOptions): ReconciledRow[] {
  const out: ReconciledRow[] = rows.map((r) => {
    if (r.status === "INVALID_PRICE" || r.status === "NO_DESCRIPTION") return { ...r, outcome: "INVALID", match: null, flags: [] };
    if (r.status === "DUPLICATE_SAME_PRICE") return { ...r, outcome: "DUPLICATE", match: null, flags: [] };
    const match = matchRow(index, r, opts);
    if (r.status === "DUPLICATE_CONFLICT") return { ...r, outcome: "CONFLICT", match, flags: [] };
    const low = r.price !== null && (scaleOf(r.price) as bigint) < (scaleOf(CONFIRM_BELOW_PRICE) as bigint);
    if (low && match.confidence === "HIGH") {
      return { ...r, outcome: "CONFIRM", match: { ...match, confidence: "MEDIUM", reasons: [...match.reasons, `price ${r.price} is unusually low (below ${CONFIRM_BELOW_PRICE}); confirm it is a real price`] }, flags: [] };
    }
    return { ...r, outcome: match.confidence === "HIGH" ? "APPLY" : match.confidence === "MEDIUM" ? "CONFIRM" : "UNRESOLVED", match, flags: [] };
  });
  // Two rows that would write the same product: same price -> keep the first; different price -> hold both.
  const claims = new Map<string, ReconciledRow[]>();
  for (const r of out) {
    if (r.outcome !== "APPLY" || !r.match?.product) continue;
    for (const id of [r.match.product.id, ...r.match.equivalents.map((e) => e.id)]) claims.set(id, [...(claims.get(id) ?? []), r]);
  }
  for (const [productId, all] of claims) {
    if (all.length < 2) continue;
    // A row that names the product's pack explicitly ("LETTUCE PNT" for Lettuce Pnt) outranks one that does not ("LETTUCE"):
    // the explicit row keeps the product, the vaguer one goes to a person.
    const direct = all.filter((r) => r.match!.product!.id === productId);
    const explicit = direct.filter((r) => {
      const b = describe(r.name);
      const p = describe(r.match!.product!.name);
      return b.form !== null && b.form === p.form;
    });
    if (explicit.length === 1 && direct.length > 1 && new Set(direct.map((r) => r.price)).size > 1) {
      for (const r of direct) {
        if (r === explicit[0]) continue;
        r.outcome = "CONFIRM";
        r.match = { ...r.match!, confidence: "MEDIUM", reasons: [...r.match!.reasons, `row ${explicit[0].rowNumber} ("${explicit[0].name}") names this product's pack exactly and keeps it; check what this row is`] };
      }
    }
    const list = all.filter((r) => r.outcome === "APPLY");
    if (list.length < 2) continue;
    const prices = new Set(list.map((r) => r.price));
    const product = list[0].match!.product!.id === productId ? list[0].match!.product! : list[0].match!.equivalents.find((e) => e.id === productId)!;
    for (const r of list) {
      if (prices.size === 1 && r === list[0]) continue;
      // An equivalent claimed by two rows is simply dropped from the row that only reached it as a duplicate.
      if (r.match!.product!.id !== productId) {
        r.match = { ...r.match!, equivalents: r.match!.equivalents.filter((e) => e.id !== productId), reasons: [...r.match!.reasons, `${product.code} is priced by another row, not as a duplicate of this one`] };
        continue;
      }
      r.outcome = "CONFLICT";
      r.flags.push(prices.size === 1 ? `rows ${list.map((x) => x.rowNumber).join(", ")} all price ${product.name} (${product.code}) at ${r.price}; kept row ${list[0].rowNumber}` : `rows ${list.map((x) => `${x.rowNumber} (${x.price})`).join(", ")} price ${product.name} (${product.code}) differently; held for a person`);
      if (prices.size === 1) r.outcome = "DUPLICATE";
    }
    if (prices.size > 1) for (const r of list) if (r.match!.product!.id === productId) r.outcome = "CONFLICT";
  }
  return out;
}

/**
 * Checks a selling price against the verified buying cost of the same product.
 * Neither value is ever changed. A mild loss (selling below cost) is flagged
 * for review; a selling price under half the cost, or over ten times it, is
 * almost certainly a typing or placeholder error in one of the books, so a
 * HIGH row is held for a person (CONFIRM) instead of being applied.
 */
export function crossCheckFlags(selling: ReconciledRow[], costByProductId: ReadonlyMap<string, string>): void {
  for (const r of selling) {
    if (!r.price || !r.match?.product || (r.outcome !== "APPLY" && r.outcome !== "CONFIRM")) continue;
    const cost = costByProductId.get(r.match.product.id);
    if (!cost) continue;
    const q = ratio4(r.price, cost);
    if (q === null) continue;
    let hold: string | null = null;
    if (q < BigInt(5_000)) hold = `selling price ${r.price} is less than half the buying cost ${cost}: check the books for a typing error`;
    else if (q > BigInt(100_000)) hold = `selling price ${r.price} is more than 10x the buying cost ${cost}: check the books for a typing error`;
    else if (q < BigInt(10_000)) r.flags.push(`selling price ${r.price} is below the buying cost ${cost} (sold at a loss)`);
    if (hold) {
      r.flags.push(hold);
      if (r.outcome === "APPLY") {
        r.outcome = "CONFIRM";
        r.match = { ...r.match, confidence: "MEDIUM", reasons: [...r.match.reasons, hold] };
      }
    }
  }
}

export type BookSummary = {
  records: number;
  valid: number;
  apply: number;
  confirm: number;
  unresolved: number;
  invalid: number;
  duplicates: number;
  conflicts: number;
  byMethod: Record<MatchMethod, number>;
  /** Distinct catalogue products that would receive a HIGH price (incl. equivalents). */
  productsPriced: number;
  unitProblems: number;
  flagged: number;
};

export function summariseBook(rows: readonly ReconciledRow[]): BookSummary {
  const byMethod: Record<MatchMethod, number> = { SAP_CODE: 0, ALIAS: 0, EXACT_IDENTITY: 0, NEAR_IDENTITY: 0, NONE: 0 };
  const priced = new Set<string>();
  let unitProblems = 0;
  for (const r of rows) {
    if (r.outcome === "APPLY" && r.match?.product) {
      byMethod[r.match.method] += 1;
      priced.add(r.match.product.id);
      for (const e of r.match.equivalents) priced.add(e.id);
    }
    if (r.match?.unit && !r.match.unit.ok) unitProblems += 1;
  }
  const n = (o: RowOutcome) => rows.filter((r) => r.outcome === o).length;
  return {
    records: rows.length,
    valid: rows.filter((r) => r.status === "VALID").length,
    apply: n("APPLY"),
    confirm: n("CONFIRM"),
    unresolved: n("UNRESOLVED"),
    invalid: n("INVALID"),
    duplicates: n("DUPLICATE"),
    conflicts: n("CONFLICT"),
    byMethod,
    productsPriced: priced.size,
    unitProblems,
    flagged: rows.filter((r) => r.flags.length > 0).length,
  };
}

/** Products priced (HIGH) by each book, and how they overlap. */
export function coverage(selling: readonly ReconciledRow[], buying: readonly ReconciledRow[]) {
  const ids = (rows: readonly ReconciledRow[]) => {
    const s = new Set<string>();
    for (const r of rows) if (r.outcome === "APPLY" && r.match?.product) [r.match.product.id, ...r.match.equivalents.map((e) => e.id)].forEach((id) => s.add(id));
    return s;
  };
  const sell = ids(selling);
  const buy = ids(buying);
  const both = [...sell].filter((id) => buy.has(id));
  return { sellingOnly: [...sell].filter((id) => !buy.has(id)), buyingOnly: [...buy].filter((id) => !sell.has(id)), both, selling: sell, buying: buy };
}
