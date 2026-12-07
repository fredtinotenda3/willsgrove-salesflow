/**
 * Units, quantities, pack sizes and dates as customers actually write them.
 * Pure functions, no I/O, so every rule here is unit-tested.
 *
 * Canonical unit codes returned (these are what the order form's Unit box
 * holds; the catalogue's own unitOfMeasure still wins when a product is
 * matched -- see lib/po-parse/resolve.ts):
 *   KG G ML L EA PNT PKT NET POC BOX BAG BUNCH HEAD DOZ TRAY CRATE CTN TUB BTL
 */

export type UnitCode = "KG" | "G" | "ML" | "L" | "EA" | "PNT" | "PKT" | "NET" | "POC" | "BOX" | "BAG" | "BUNCH" | "HEAD" | "DOZ" | "TRAY" | "CRATE" | "CTN" | "TUB" | "BTL";

const UNIT_ALIASES: Record<string, UnitCode> = {
  kg: "KG", kgs: "KG", kgm: "KG", kilo: "KG", kilos: "KG", kilogram: "KG", kilograms: "KG", "kg's": "KG",
  g: "G", gm: "G", gms: "G", gr: "G", grm: "G", gram: "G", grams: "G",
  ml: "ML", mls: "ML", millilitre: "ML", milliliter: "ML",
  l: "L", lt: "L", ltr: "L", ltrs: "L", litre: "L", litres: "L", liter: "L", liters: "L",
  ea: "EA", each: "EA", pc: "EA", pcs: "EA", piece: "EA", pieces: "EA", unit: "EA", units: "EA", single: "EA", singles: "EA", ones: "EA",
  pnt: "PNT", pnts: "PNT", pnp: "PNT", pnnet: "PNT", punnet: "PNT", punnets: "PNT", punet: "PNT", punnett: "PNT", pun: "PNT",
  pkt: "PKT", pkts: "PKT", pk: "PKT", pac: "PKT", pacs: "PKT", pks: "PKT", pack: "PKT", packs: "PKT", packet: "PKT", packets: "PKT", pkg: "PKT", sachet: "PKT", sachets: "PKT", satchet: "PKT", satchets: "PKT",
  // Milestone 18: produce packaging -- a mesh NET (e.g. onions/oranges 2kg) and a POCKET (POC, e.g. 4kg+ oranges, onions, potatoes).
  net: "NET", nets: "NET",
  poc: "POC", pocs: "POC", pocket: "POC", pockets: "POC",
  box: "BOX", boxes: "BOX", bx: "BOX", bxs: "BOX",
  bag: "BAG", bags: "BAG", sack: "BAG", sacks: "BAG",
  bunch: "BUNCH", bunches: "BUNCH", bundle: "BUNCH", bundles: "BUNCH", bndl: "BUNCH", bunc: "BUNCH",
  head: "HEAD", heads: "HEAD", hd: "HEAD", hds: "HEAD",
  doz: "DOZ", dozen: "DOZ", dozens: "DOZ",
  tray: "TRAY", trays: "TRAY",
  crate: "CRATE", crates: "CRATE",
  ctn: "CTN", ctns: "CTN", carton: "CTN", cartons: "CTN", case: "CTN", cases: "CTN",
  tub: "TUB", tubs: "TUB",
  btl: "BTL", btls: "BTL", bottle: "BTL", bottles: "BTL",
};

/** All words that can act as a unit in free text. */
export const UNIT_WORD_PATTERN = Object.keys(UNIT_ALIASES)
  .sort((a, b) => b.length - a.length)
  .map((w) => w.replace(/[.*+?^${}()|[\]\\']/g, "\\$&"))
  .join("|");

export function canonicalUnit(raw: string | null | undefined): UnitCode | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/\.$/, "");
  return UNIT_ALIASES[key] ?? null;
}

export function isMeasureUnit(unit: UnitCode | null): boolean {
  return unit === "KG" || unit === "G" || unit === "ML" || unit === "L";
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40,
  fifty: 50, half: 0.5, quarter: 0.25, couple: 2, pair: 2,
};

export const NUMBER_WORD_PATTERN = Object.keys(NUMBER_WORDS).filter((w) => w !== "a" && w !== "an").join("|");

export function numberWordValue(word: string): number | null {
  const v = NUMBER_WORDS[word.trim().toLowerCase()];
  return v === undefined ? null : v;
}

/** "2,5" -> 2.5 ; "1,250" -> 1250 ; "1 250" -> 1250 ; "1/2" -> 0.5 ; "1½" -> 1.5 */
export function parseQuantityNumber(raw: string): number | null {
  let s = raw.trim().replace(/\s+/g, " ");
  if (s === "") return null;
  const halves: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75 };
  const mixed = /^(\d+)?\s*([½¼¾])$/.exec(s);
  if (mixed) return Number(mixed[1] ?? 0) + halves[mixed[2]!]!;
  const frac = /^(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)$/.exec(s);
  if (frac) {
    const d = Number(frac[3]);
    if (d === 0) return null;
    return Number(frac[1] ?? 0) + Number(frac[2]) / d;
  }
  if (/^\d{1,3}(?:[ ,]\d{3})+(?:\.\d+)?$/.test(s)) s = s.replace(/[ ,]/g, "");
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(",", ".");
  else if (/^\d+,\d{3}$/.test(s)) s = s.replace(",", "");
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Decimal string with up to 4 places, no trailing zeros; null if not > 0. */
export function toDecimalString(value: number | null): string | null {
  if (value === null || !Number.isFinite(value) || value <= 0 || value > 99_999_999_999_999) return null;
  const fixed = Number(value.toFixed(4));
  if (fixed <= 0) return null;
  return String(fixed);
}

// ---------------------------------------------------------------------------
// Pack sizes
// ---------------------------------------------------------------------------

export type PackSize =
  | { kind: "weight"; grams: number; label: string }
  | { kind: "volume"; ml: number; label: string }
  | { kind: "count"; count: number; label: string }
  | { kind: "multipack"; n: number; grams: number; label: string };

const WEIGHT_RE = /(\d+(?:[.,]\d+)?)\s*(kgs?|kilos?|gm|gms|grams?|g)\b/i;
const VOLUME_RE = /(\d+(?:[.,]\d+)?)\s*(mls?|ltrs?|litres?|liters?|lt|l)\b/i;
const COUNT_RE = /\b(\d{1,3})\s*(?:'?s)\b/i; // 6s, 6's
const MULTI_RE = /(\d{1,3})\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(kgs?|g|gm|ml|l)\b/i;

function gramsOf(value: number, unit: string): number {
  return /^k/i.test(unit) ? value * 1000 : value;
}

export function parsePackSize(text: string): PackSize | null {
  const multi = MULTI_RE.exec(text);
  if (multi) {
    const per = parseQuantityNumber(multi[2]!);
    if (per !== null && /^(kgs?|g|gm)$/i.test(multi[3]!)) {
      return { kind: "multipack", n: Number(multi[1]), grams: gramsOf(per, multi[3]!), label: `${multi[1]}x${multi[2]}${multi[3]!.toUpperCase()}` };
    }
  }
  const weight = WEIGHT_RE.exec(text);
  if (weight) {
    const v = parseQuantityNumber(weight[1]!);
    if (v !== null) return { kind: "weight", grams: gramsOf(v, weight[2]!), label: `${weight[1]}${/^k/i.test(weight[2]!) ? "KG" : "G"}` };
  }
  const volume = VOLUME_RE.exec(text);
  if (volume) {
    const v = parseQuantityNumber(volume[1]!);
    if (v !== null) {
      const ml = /^(l|lt|ltrs?|litres?|liters?)$/i.test(volume[2]!) ? v * 1000 : v;
      return { kind: "volume", ml, label: `${volume[1]}${/^m/i.test(volume[2]!) ? "ML" : "L"}` };
    }
  }
  const count = COUNT_RE.exec(text);
  if (count) return { kind: "count", count: Number(count[1]), label: `${count[1]}S` };
  return null;
}

export function packSizesEqual(a: PackSize, b: PackSize): boolean {
  if (a.kind !== b.kind) {
    // 8x1.5kg and 1.5kg describe the same retail pack for matching purposes
    if (a.kind === "multipack" && b.kind === "weight") return Math.abs(a.grams - b.grams) < 1;
    if (b.kind === "multipack" && a.kind === "weight") return Math.abs(b.grams - a.grams) < 1;
    return false;
  }
  switch (a.kind) {
    case "weight":
      return Math.abs(a.grams - (b as typeof a).grams) < 1;
    case "volume":
      return Math.abs(a.ml - (b as typeof a).ml) < 1;
    case "count":
      return a.count === (b as typeof a).count;
    case "multipack":
      return a.n === (b as typeof a).n && Math.abs(a.grams - (b as typeof a).grams) < 1;
  }
}

// ---------------------------------------------------------------------------
// Dates (day-first: Zimbabwe / UK convention)
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function validYmd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function fullYear(y: number): number {
  return y < 100 ? 2000 + y : y;
}

export type DateOrder = "DMY" | "MDY";

/**
 * Which way round a document writes numeric dates. Day-first is the local
 * convention, but ERP prints from US-configured systems (e.g. Microsoft
 * Dynamics: "11/29/26") are month-first. Any date with a first part > 12
 * proves day-first; a second part > 12 proves month-first. Null = can't tell
 * (then day-first is assumed).
 */
export function detectDateOrder(text: string): DateOrder | null {
  let dmy = 0;
  let mdy = 0;
  for (const m of text.matchAll(/\b(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{2}|\d{4})\b/g)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) dmy++;
    if (b > 12 && a <= 12) mdy++;
  }
  if (dmy === 0 && mdy === 0) return null;
  return mdy > dmy ? "MDY" : "DMY";
}

/** Returns the FIRST valid date in `text` as YYYY-MM-DD (day-first unless the document is known to be month-first). */
export function parseDateFromText(text: string, order: DateOrder | null = null): string | null {
  const iso = /\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/.exec(text);
  if (iso) {
    const r = validYmd(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (r) return r;
  }
  const numeric = /\b(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{2}|\d{4})\b/.exec(text);
  if (numeric) {
    const y = fullYear(Number(numeric[3]));
    const a = Number(numeric[1]);
    const b = Number(numeric[2]);
    const r = order === "MDY" ? validYmd(y, a, b) : validYmd(y, b, a);
    if (r) return r;
  }
  const named = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s*(\d{2,4})?\b/i.exec(text);
  if (named) {
    const month = MONTHS[named[2]!.toLowerCase()];
    const year = named[3] ? fullYear(Number(named[3])) : new Date().getUTCFullYear();
    if (month) {
      const r = validYmd(year, month, Number(named[1]));
      if (r) return r;
    }
  }
  const usNamed = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i.exec(text);
  if (usNamed) {
    const month = MONTHS[usNamed[1]!.toLowerCase()];
    if (month) {
      const r = validYmd(Number(usNamed[3]), month, Number(usNamed[2]));
      if (r) return r;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Selling unit from a catalogue item name
// ---------------------------------------------------------------------------

/**
 * Most catalogue items carry no SAP unitOfMeasure; the selling unit is in
 * the item name's suffix instead ("Bananas P/KG", "Tomatoes 250G-PTN",
 * "Broccoli 300G Pnt", "Pineapple Each"). Returns null when the name does
 * not state a selling unit -- a bare pack size ("Sugar 2KG") is NOT read as
 * a unit, because whether that sells per bag or per kg is not knowable from
 * the name.
 */
export function sellingUnitFromName(name: string | null | undefined): UnitCode | null {
  if (!name) return null;
  const n = name.toUpperCase().replace(/\s+/g, " ").trim();
  if (/(?:\bP\s*\/\s*KG|\bPER\s+KG|\/\s*KG|\bPKG)\s*$/.test(n)) return "KG";
  if (/(?:^|[\s\-])(?:PNT|PNTS|PTN|PNP|PUNNETS?)\s*$/.test(n)) return "PNT";
  if (/\d(?:G|KG)\s*-\s*(?:PNT|PTN|PNP)\b/.test(n)) return "PNT";
  if (/\bKGS?\s*$/.test(n) && !/\d\s*KGS?\s*$/.test(n)) return "KG"; // "Carrots KG", not "Sugar 2KG"
  if (/(?:^|[\s\-\/])(?:PNT|PTN|PNP|PUNNETS?)(?=[\s\-\/]|$)/.test(n)) return "PNT"; // "Broccoli Pnt 300G"
  if (/(?:^|[\s\-])(?:EACH|EA)(?=[\s\-]|$)/.test(n)) return "EA"; // "Cabbage - each LARGE"
  const last = n.split(" ").at(-1) ?? "";
  const unit = canonicalUnit(last);
  if (unit && !isMeasureUnit(unit)) return unit; // EACH, BOX, TRAY, BUNCH, HEAD, PKT, BAG ...
  return null;
}

/**
 * The Unit to pre-fill on an order line from a catalogue item name.
 *
 * Business rule (Willsgrove): the unit is the measurement written at the END
 * of the item description. First the explicit selling unit (P/KG, PER KG,
 * PNT, 250G-PTN, EACH, BOX, TRAY...), otherwise the unit of the trailing pack
 * size: "Apples Fuji 1.5Kg" -> KG, "Tomato Sauce 500G" -> G, "Milk 2L" -> L,
 * "Juice 750ML" -> ML. The field stays editable; nothing is filled when the
 * name ends in neither (e.g. "Apples 6s", "Bread Loaf").
 */
export function unitFromProductName(name: string | null | undefined): UnitCode | null {
  const explicit = sellingUnitFromName(name);
  if (explicit || !name) return explicit;
  const tail = /(\d+(?:[.,]\d+)?)\s*(KGS?|G|GM|GMS|GRAMS?|ML|LTRS?|LITRES?|LITERS?|LT|L)\s*$/i.exec(name.trim());
  return tail ? canonicalUnit(tail[2]) : null;
}

// ---------------------------------------------------------------------------
// Milestone 18 -- selling unit for fresh produce
// ---------------------------------------------------------------------------

/** Catalogue categories that hold fresh produce (SAP item groups as imported). */
export const FRESH_PRODUCE_CATEGORIES = ["Fruits", "Veg", "Apples", "Banana", "Citrus", "Stone Fruits", "Brassica", "Fresh Produce", "Grapes", "Pepper", "Tomatoes", "Onions"] as const;

export function isFreshProduce(category: string | null | undefined): boolean {
  if (!category) return false;
  const c = category.trim().toLowerCase();
  return FRESH_PRODUCE_CATEGORIES.some((x) => x.toLowerCase() === c);
}

/**
 * Willsgrove's packing rules for fresh produce, from the pack written in the
 * item name (used only when the name does not already say the unit):
 *   loose / per kg                 -> KG   ("Apple Top Red Loose")
 *   a count pack: 6's, 2's, 6s     -> PNT  ("Apples 6's", "Orange 6's")
 *   up to 1 kg (500g, 1kg)         -> PNT  ("Onion 500g")
 *   1.5 kg                         -> PKT  ("Apples Fuji 1.5Kg")
 *   2 kg up to 3 kg                -> NET  ("Orange 2kg", "Onion 2kg")
 *   3 kg and more                  -> POC  ("Orange 4kg", "Potatoes 10Kg")
 *   a box / crate / tray in the name wins over the weight ("Lemon Box 15Kg" -> BOX)
 * A multi-pack ("8 X 1.5Kg Econo") is left for the operator: whether it is
 * sold per case or per pack is not knowable from the name.
 */
export function produceUnitFromName(name: string | null | undefined): UnitCode | null {
  if (!name) return null;
  const n = name.toUpperCase().replace(/\s+/g, " ").trim();
  if (/\b(LOOSE|LSE)\b|PER\s*KG|P\s*\/\s*KG/.test(n)) return "KG";
  if (/\d+\s*X\s*\d/.test(n)) return null;
  const container = /(?:^|[\s\-\/(])(BOX|BOXES|CRATE|CRATES|TRAY|TRAYS|CTN|CARTON)(?=[\s\-\/)]|$)/.exec(n);
  if (container) return canonicalUnit(container[1]);
  if (/\b\d{1,2}\s*['\u2019`]?\s*S\b/.test(n)) return "PNT";
  const weights = [...n.matchAll(/(\d+(?:[.,]\d+)?)\s*(KGS?|KILOS?|G|GM|GMS|GR|GRAMS?)\b/g)];
  const last = weights.at(-1);
  if (!last) return null;
  const value = Number(last[1].replace(",", "."));
  if (!Number.isFinite(value) || value <= 0) return null;
  const kg = /^K/.test(last[2]) ? value : value / 1000;
  if (kg <= 1) return "PNT";
  if (kg < 2) return "PKT";
  if (kg < 3) return "NET";
  return "POC";
}

/**
 * The Unit to pre-fill on an order line for a catalogue product:
 *   1. the product's SAP unit of measure, when set;
 *   2. the selling unit the name states (P/KG, PNT, PKT, NET, POC, EACH, BOX ...);
 *   3. fresh produce: the packing rules above;
 *   4. anything else: the unit of the trailing pack size (500G -> G, 2L -> L).
 * Always editable on the form; null when nothing can be told.
 */
export function unitForProduct(product: { itemName: string; unitOfMeasure?: string | null; category?: string | null }): string | null {
  const sap = product.unitOfMeasure?.trim();
  if (sap) return sap.toUpperCase();
  const stated = sellingUnitFromName(product.itemName);
  if (stated) return stated;
  if (isFreshProduce(product.category)) return produceUnitFromName(product.itemName);
  return unitFromProductName(product.itemName);
}

