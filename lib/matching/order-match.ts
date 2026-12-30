/**
 * Milestone 76 -- which SAP product the words on a customer's order mean. Pure, no database.
 *
 * Words are read as attributes (item, variety, size, count, pack, per kg), never compared as text, so
 * "PLUMS /KG" = "Plums Per Kg" and "APPLES T/R P/KG" = "Apple Top Red Per Kg". Reading is lib/pricing/price-book-core.ts
 * `describe`, after spelling and trade words are put in one form on both sides (`plainWords`).
 *
 *   SAME     every attribute agrees. SAP often holds one item under several codes ("Plums Kg" 0718, "Plums Per Kg"
 *            0009): the code this customer is invoiced on, then the one SAP invoices most, then the priced one.
 *   MINOR    only a detail that does not change the item differs (LOCAL, ECON, net against pocket).
 *   OPEN     the order leaves something out (no size). Chosen only when one item fits, or the invoices or the price settle it.
 *   CLASH    another size, variety or way of selling. Never chosen: offered as a suggestion, with the reason.
 */
import { describe, type Attrs } from "@/lib/pricing/price-book-core";

export type OrderProduct = { id: string; code: string; name: string; unit: string | null; category: string | null };
type Reading = { a: Attrs; core: string[]; grade: string[]; /** Punnet or packet, when the words say which. */ pack: "PNT" | "PKT" | null };
type Entry = OrderProduct & Reading & { fresh: boolean; lesser: boolean; family: string };

/** What is known about a product outside its name. Counts of SAP invoice lines; the customer's price today. */
export type Evidence = { customer: (code: string) => number; anyone: (code: string) => number; price: (id: string) => string | null };
export const NO_EVIDENCE: Evidence = { customer: () => 0, anyone: () => 0, price: () => null };

export type OrderIndex = { entries: Entry[]; byId: Map<string, Entry>; byWord: Map<string, Entry[]>; freshWords: Map<string, number>; weight: (word: string) => number };
export type OrderSuggestion = { product: OrderProduct; score: number; why: string };
export type OrderMatch = {
  product: OrderProduct | null;
  /** 0..1, for ordering and display. */
  score: number;
  /** Set when the choice rests on more than the words, so the operator can see why. */
  note: string | null;
  suggestions: OrderSuggestion[];
};
export type OrderWording = { text: string; /** The order's own unit column. */ unit?: string | null; /** The price written on the order. */ price?: string | null };

const FRESH = /^(veg|fruits?|banana|citrus|stone fruits|brassica|grapes|apples|pepper|tomatoes|onions)$/i;

/** One form for trade words, short forms and spellings. Applied to orders and to SAP names alike. */
const WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  // How it is sold
  [/\bP\s*[.\-]\s*KGS?\b|\bPER\s+KILO(GRAM)?S?\b|\bA\s+KG\b|@\s*KG\b|\bP\s+KG\b/g, " PER KG "],
  [/\b(?:1\s*\/\s*2|HALF)\s*(?:A\s+)?KGS?\b/g, " 500G "],
  [/(\d)\s*(?:GMS?|GRS|GRMS)\b/g, "$1G "],
  [/\b(\d+)\s*-?\s*(?:PACK|PK|PCS|PIECES)\b/g, " $1S "],
  [/\bDOZEN\b/g, " 12S "],
  [/\bPRE\s*-?\s*PACK(?:ED|S)?\b|\bP\s*\/\s*PACK\b|\bPUNN?ETT?S?\b|\bPKG\b|\bPNP\b/g, " PNT "],
  [/\bBNCH\b|\bBUN\b|\bBUNDLES?\b|\bBDLS?\b/g, " BUNCH "],
  [/\bCTNS?\b|\bCARTONS?\b|\bCASES?\b/g, " BOX "],
  [/\bPOCK\b|\bPKTS?\.(?=\s|$)/g, " PKT "],
  // Apples
  [/\bT\s*[/.\-]\s*(?:R|RED)\b|\bT\s+RED\b/g, " TOP RED "],
  [/\bR\s*[.\-]\s*G(?:ALA)?\b|\bR\s+GALA\b/g, " ROYAL GALA "],
  [/\bG\s*[.\-]\s*S(?:MITH)?\b|\bG\s+SMITH\b|\bG\s*\/\s*SMITHS?\b/g, " GRANNY SMITH "],
  [/\bG\s*[.\-]\s*D(?:EL)?\b|\bG\s+DEL\b|\bGOLDEN\s+DEL\b/g, " GOLDEN DELICIOUS "],
  [/\bCRIPPS?\s+PINK\b|\bPINK\s+LADY\b|\bC\s*[/.\-]?\s*PINK\b/g, " CRISP PINK "],
  // Trade names and spellings
  [/\bAVO(?:CADO)?S?\b(?:\s+PEARS?\b)?/g, " AVOCADO "],
  [/\bAUBERGINES?\b/g, " BRINJAL "],
  [/\bEGG\s*PLANTS?\b/g, " BRINJAL "],
  [/\b(?:BABY\s+)?(?:COURGETTES?|ZUCCHINIS?)\b/g, " BABY MARROW "],
  [/\bCAPSICUMS?\b/g, " PEPPER "],
  [/\bPAPAYAS?\b/g, " PAW PAW "],
  [/\bMANDARINS?\b|\bTANGERINES?\b|\bNA+R?TJ[A-Z]*\b/g, " NAARTJIE "],
  [/\bBABY\s+GEMS?\b(?!\s*SQUASH|\s+LETTUCE)/g, " BABY GEMSQUASH "],
  [/\bGEMS?\s*SQUASH(?:ES)?\b/g, " GEMSQUASH "],
  [/\bDHAN?M?IA\b|\bCILANTRO\b|\bCORR?IANDER\b/g, " CORIANDER "],
  [/\bGREEN\s+ONIONS?\b|\bONIONS?\s+GREEN\b/g, " SPRING ONION "],
  [/\bSWEET\s*MELONS?\b|\bMELONS?\s+SWEET\b/g, " SWEET MELON "],
  [/\bSPANSPEKS?\b/g, " SPANSPECK "],
  [/\bMANGE\s+TOUTS?\b/g, " MANGETOUT "],
  [/\bPASSION\s+FRUITS?\b/g, " GRANADILLA "],
  [/\bSUGAR\s*SNAPS?\b/g, " SUGAR SNAP "],
  [/\bB(?:OU|O)K\s*CH(?:OI|OY)\b|\bPA[CK]K?\s*CH(?:OI|OY)\b/g, " PAK CHOI "],
  [/\bSPUDS?\b|\bPOTS\b|\bPOTATOTES\b/g, " POTATO "],
  [/\bTOMS\b/g, " TOMATO "],
  [/\bCAULI\b/g, " CAULIFLOWER "],
  [/\bBROC\b|\bBROCC?OLL?I\b/g, " BROCCOLI "],
  [/\bCUCS?\b|\bCUKES?\b/g, " CUCUMBER "],
  [/\bCHERRIE\b/g, " CHERRY "],
  [/\bCHILL?IE?S?\b|\bCHILL?Y\b/g, " CHILLI "],
  [/\bPOTATOE\b/g, " POTATO "],
  [/\bMANGOE\b/g, " MANGO "],
  [/\bPOTTATOE?S?\b/g, " POTATO "],
  [/\bSTRAWBS?\b/g, " STRAWBERRY "],
  [/\bRADD?ISH(?:ES)?\b|\bREDISH\b/g, " RADISH "],
  [/\bT[EU]R?MERIC\b/g, " TURMERIC "],
  [/\bPATT[IY]\s*PANS?\b/g, " PATTIPAN "],
  [/\bCHOMOLL?IA\b/g, " CHOMOLIA "],
  [/\bCHERRRY\b/g, " CHERRY "],
  [/\bRASBERR(?:Y|IES)\b/g, " RASPBERRY "],
  [/\bBAZIL\b/g, " BASIL "],
  [/\bARTCHOKES?\b/g, " ARTICHOKE "],
  [/\bCELERY\s+FINGERS?\b/g, " CELERY STICKS "],
  [/\bHUBB?ARD\b|\bHUBBARB\b/g, " HUBARD "],
  [/\bM\s*\/\s*DO?WN\b|\bMARK\s+D\b/g, " MARKDOWN "],
  [/\bAJ\s*'?\s*S?\b(?:\s+COUNTRY\s+STYLE)?/g, " "],
  [/\b(CAULIFLOWER|BROCCOLI)\s+FLORETS?\b/g, " $1 "],
  [/\bELEPHANT\s+GIANT\b|\bGIANT\s+ELEPHANT\b/g, " ELEPHANT "],
  [/\bCABBAGES?\W+PAK\s+CHOI\b/g, " PAK CHOI "],
  [/\bPAK\s+CHOI\s+CHINESE\s+VEG(?:ETABLES?)?\b/g, " PAK CHOI "],
  [/\b(PINEAPPLES?)\s+QUEEN\b|\bQUEEN\s+(PINEAPPLES?)\b/g, " $1$2 "],
  [/\bSTIR\s*-?\s*FRY\s+MIX\b|\bSTIRFRY\b/g, " STIR FRY "],
  // Words that say nothing about which item it is
  [/\b(?:PLEASE|PLS|PLZ|PREMIUM|QUALITY|CLASS\s*(?:1|A|I)|GRADE\s+A|GOOD|NICE|COBS?|UNWASHED|SKU|ITEM)\b/g, " "],
];
const APPLE_SHORT: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bTR\b/g, " TOP RED "], [/\bRG\b|\bGALA\b/g, " ROYAL GALA "], [/\bGS\b|\bGRANNY\b(?!\s+SMITH)/g, " GRANNY SMITH "], [/\bGD\b|\bGOLDEN\b(?!\s+DEL)/g, " GOLDEN DELICIOUS "],
];

export function plainWords(text: string): string {
  let s = ` ${text.toUpperCase()} `;
  if (/\bAPPLES?\b/.test(s)) {
    s = s.replace(/\bROYAL\s+GALA\b|\bR\s*\/\s*GALA\b/g, " R/G ");
    for (const [re, to] of APPLE_SHORT) s = s.replace(re, to);
  }
  for (const [re, to] of WORDS) s = s.replace(re, to);
  if (/\bGARLIC\b/.test(s)) s = s.replace(/\bPLAIN\b/g, " ");
  return s.replace(/\s+/g, " ").trim();
}

const GRADES = new Set(["SMALL", "MEDIUM", "MED", "EXTRA", "JUMBO"]);
/** Words that describe the item rather than name it: missing one matters less when ranking suggestions. */
const DESCRIBES = new Set(["RED", "GREEN", "YELLOW", "WHITE", "BROWN", "BLACK", "PURPLE", "ORANGE", "BABY", "MINI", "MIXED", "MIX", "PEELED", "CHOPPED", "SLICED", "CUBED", "SHREDDED", "CRUSHED", "WASHED", "ENGLISH", "FINE", "SWEET"]);
const LESSER = new Set(["MARKDOWN", "SECOND", "REJECT", "GRADE", "PROMO", "STAFF"]);

function read(text: string): Reading {
  const words = plainWords(text);
  const a = describe(words);
  const pack = /\b(PNTS?|PTN|PUN)\b/.test(words) ? "PNT" : /\b(PKTS?|PAC|PACKETS?|BAGS?)\b/.test(words) ? "PKT" : null;
  const grade = [...a.core.filter((w) => GRADES.has(w)).map((w) => (w === "MED" ? "MEDIUM" : w)), ...a.soft.filter((w) => w === "LARGE")].sort();
  // LSE / LOOSE with no size is per kg.
  if (/\b(LSE|LOOSE)\b/.test(text.toUpperCase()) && !a.size && a.form === null && a.count === null) a.perKg = true;
  return { a: { ...a, soft: a.soft.filter((w) => w !== "LARGE") }, core: a.core.filter((w) => !GRADES.has(w)), grade, pack };
}

const kindOf = (unit: string | null | undefined) => {
  const u = (unit ?? "").trim().toUpperCase();
  return u === "KG" ? "KG" : u === "BOX" || u === "CRATE" ? "BOX" : u ? "PACK" : null;
};

export function indexForOrders(products: readonly OrderProduct[]): OrderIndex {
  const entries = products.map((p): Entry => {
    const { a, core, grade, pack } = read(p.name);
    // SAP names often leave the way of selling to the unit: "Corriander", unit KG.
    if (!a.perKg && !a.size && a.count === null && a.form === null && a.multipack === null) {
      if (kindOf(p.unit) === "KG") a.perKg = true;
      else if (kindOf(p.unit) === "BOX") a.form = "BOX";
    }
    const family = [core.join(" "), grade.join(" "), a.size, a.perKg && !a.size, a.count, a.multipack, a.fraction, a.soft.join(" "), container(a), pack].join("|");
    return { ...p, a, core, grade, pack, fresh: FRESH.test((p.category ?? "").trim()), lesser: core.some((w) => LESSER.has(w)), family };
  });
  const byWord = new Map<string, Entry[]>();
  const freshWords = new Map<string, number>();
  for (const e of entries) for (const w of e.core) {
    const l = byWord.get(w);
    if (l) l.push(e);
    else byWord.set(w, [e]);
    if (e.fresh) freshWords.set(w, (freshWords.get(w) ?? 0) + 1);
  }
  const n = Math.max(entries.length, 2);
  return { entries, byId: new Map(entries.map((e) => [e.id, e])), byWord, freshWords, weight: (w) => (DESCRIBES.has(w) ? 0.5 : 1) * (0.35 + Math.log(n / (byWord.get(w)?.length ?? 1)) / Math.log(n)) };
}

/** Packs of one kind: which kind it is only matters when nothing else decides. */
function container(a: Attrs): string {
  if (a.multipack || a.form === "BOX" || a.form === "CRATE") return "BOX";
  if (a.form === "EACH" || a.form === "HEAD") return "ONE";
  if (a.form === "BUNCH" || a.form === "TRAY") return a.form;
  return a.form === null ? "-" : "PACK";
}

// ---------------------------------------------------------------------------
// Spelling

/** Edits between two words (a swap of neighbours counts once); stops counting past 2. */
export function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, before[j - 2]! + 1);
      row.push(v);
    }
    before = prev;
    prev = row;
  }
  return prev[b.length]!;
}

const plurals = (w: string) => [w.endsWith("Y") ? `${w.slice(0, -1)}IES` : /(CH|SH|X|O)$/.test(w) ? `${w}ES` : `${w}S`];

/** A word no product has, read as the one fresh-produce word it can be: a slip ("BROCOLI"), or a cut-off word ("MUSHRO"). */
function correct(index: OrderIndex, word: string): string {
  if (index.freshWords.has(word) || (index.byWord.get(word)?.length ?? 0) > 5 || word.length < 4 || /\d/.test(word)) return word;
  if (word.length >= 5) {
    // A word some other product does have ("Potatoe Chips") is only corrected by one letter.
    const known = index.byWord.has(word);
    const allowed = word.length >= 8 && !known ? 2 : 1;
    let best: string[] = [];
    let least = allowed + 1;
    for (const w of index.freshWords.keys()) {
      if (w.length < 5 || w[0] !== word[0]) continue;
      // Against the plural too: "PEAHES" has lost a letter of PEACHES, but reads as two away from PEACH.
      const d = Math.min(editDistance(word, w), ...plurals(w).map((x) => Math.min(editDistance(word, x), editDistance(`${word}S`, x))));
      if (d < least) { least = d; best = [w]; } else if (d === least && d <= allowed) best.push(w);
    }
    if (best.length === 1) return best[0]!;
    if (best.length > 1 || known) return word;
  } else if (index.byWord.has(word)) return word;
  const longer = [...index.freshWords.keys()].filter((w) => w.startsWith(word));
  return longer.length === 1 ? longer[0]! : word;
}

type Words = Reading & { corrected: string[] };

function readOrder(index: OrderIndex, w: OrderWording): Words {
  const { a, core, grade, pack } = read(w.text);
  const corrected: string[] = [];
  const fixed = new Set<string>();
  for (const word of core) {
    // "SWEETPEPPER" -> SWEET PEPPER
    let split: string[] | null = null;
    if (!index.byWord.has(word) && word.length >= 7) for (let i = 3; i <= word.length - 3 && !split; i++) if (index.freshWords.has(word.slice(0, i)) && index.freshWords.has(word.slice(i))) split = [word.slice(0, i), word.slice(i)];
    const to = split ?? [correct(index, word)];
    if (to.length > 1 || to[0] !== word) corrected.push(`${word.toLowerCase()} read as ${to.join(" ").toLowerCase()}`);
    for (const x of to) fixed.add(x);
  }
  // The order's own unit column fills in what the words leave out.
  if (!a.perKg && !a.size && a.count === null && a.form === null && a.multipack === null) {
    const unit = (w.unit ?? "").trim().toUpperCase();
    if (unit === "KG") a.perKg = true;
    else if (unit === "BOX" || unit === "CRATE") a.form = "BOX";
    else if (unit === "PNT" || unit === "PKT") a.form = "PACK";
    else if (unit === "BUNCH" || unit === "HEAD" || unit === "TRAY") a.form = unit;
  }
  return { a, core: [...fixed].sort(), grade, pack, corrected };
}

// ---------------------------------------------------------------------------
// Comparing

const amount = (t: string) => {
  const n = Number(t.replace(/[A-Z]+$/, ""));
  const ml = t.endsWith("ML");
  return n >= 1000 ? `${n / 1000} ${ml ? "L" : "kg"}` : `${n} ${ml ? "ml" : "g"}`;
};
const list = (w: readonly string[]) => w.map((x) => x.toLowerCase()).join(" ");
const how = (a: Attrs) => (container(a) === "BOX" ? "by the box" : a.size ? `${amount(a.size)} pack` : a.perKg ? "per kg" : a.count !== null ? `${a.count}s` : a.form ? a.form.toLowerCase() : null);

type Compared = { missing: string[]; extra: string[]; clash: string[]; open: string[]; minor: string[]; cost: number };

function against(w: Words, e: Entry): Compared {
  const r: Compared = { missing: w.core.filter((x) => !e.core.includes(x)), extra: e.core.filter((x) => !w.core.includes(x)), clash: [], open: [], minor: [], cost: 0 };
  const minor = (text: string, cost: number) => { r.minor.push(text); r.cost += cost; };
  const open = (text: string, cost: number) => { r.open.push(text); r.cost += cost; };
  const a = w.a;
  const b = e.a;
  const kgA = a.perKg && !a.size;
  const kgB = b.perKg && !b.size;
  const boxA = container(a) === "BOX";
  const boxB = container(b) === "BOX";
  const unstated = !kgA && !boxA && !a.size && a.count === null && a.form === null;

  if (a.fraction !== b.fraction) r.clash.push(b.fraction ? `${b.fraction.toLowerCase()} only` : `not a ${a.fraction!.toLowerCase()}`);
  if (a.multipack !== b.multipack && (a.multipack ? true : !boxA || a.size !== null)) r.clash.push(b.multipack ? "a case of packs" : "not a case of packs");
  else if (boxA !== boxB) {
    if (unstated) open("sold by the box", 4);
    else r.clash.push(boxB ? "sold by the box" : "not a box");
  } else if (kgA !== kgB) {
    if (unstated) open("sold per kg", 3);
    else r.clash.push(`sold ${how(b) ?? "another way"}, not ${how(a) ?? "that way"}`);
  }
  if (a.size !== b.size && r.clash.length === 0) {
    if (a.size && b.size) r.clash.push(`${amount(b.size)}, not ${amount(a.size)}`);
    else if (a.size) {
      if (b.count !== null) r.clash.push(`${b.count}s, not ${amount(a.size)}`);
      else if (["ONE", "BUNCH", "TRAY"].includes(container(b))) r.clash.push(`sold ${how(b)}, not ${amount(a.size)}`);
      else minor("SAP's name gives no size", 3);
    } else if (!kgB) open(`${amount(b.size!)}; the order gives no size`, 4);
  }
  if (a.count !== b.count) {
    if (a.count !== null && b.count !== null) r.clash.push(`${b.count}s, not ${a.count}s`);
    else if (a.count !== null) { if (b.size && !a.size) r.clash.push(`${amount(b.size)}, not ${a.count}s`); else if (!a.size) minor("SAP's name gives no count", 3); }
    else if (!b.size || !a.size) open(`${b.count}s`, 4);
  }
  const ca = container(a);
  const cb = container(b);
  if (r.clash.length === 0 && !boxA && !boxB && !kgA && !kgB && ca !== cb) {
    const sized = (a.size !== null && a.size === b.size) || (a.count !== null && a.count === b.count);
    if (ca === "-" || cb === "-") { if (!sized && !(b.size && !a.size)) (ca === "-" ? open : minor)(`sold ${how(b) ?? "by the piece"}`, ca === "-" ? 2 : 1); else r.cost += 0.2; }
    else r.clash.push(`sold ${how(b) ?? cb.toLowerCase()}, not ${how(a) ?? ca.toLowerCase()}`);
  } else if (ca === cb && a.form !== b.form && a.form !== null && b.form !== null && (a.form === "NET" || a.form === "POC" || b.form === "NET" || b.form === "POC")) minor(b.form === "POC" ? "pocket" : b.form.toLowerCase(), 1);
  if (w.pack && e.pack && w.pack !== e.pack) minor(e.pack === "PNT" ? "punnet" : "packet", 2);
  const soft = [...a.soft.filter((x) => !b.soft.includes(x)), ...b.soft.filter((x) => !a.soft.includes(x))];
  if ((a.soft.includes("LOCAL") && b.soft.includes("IMPORTED")) || (a.soft.includes("IMPORTED") && b.soft.includes("LOCAL"))) r.clash.push(b.soft.includes("LOCAL") ? "local, not imported" : "imported, not local");
  else for (const s of soft) minor(b.soft.includes(s) ? list([s]) : `not marked ${list([s])}`, s === "LOCAL" || s === "IMPORTED" ? 1.5 : 1);
  if (w.grade.join() !== e.grade.join()) {
    if (w.grade.length > 0 && e.grade.length > 0) r.clash.push(`${list(e.grade)}, not ${list(w.grade)}`);
    else if (e.grade.length > 0) open(list(e.grade), 3);
    else minor(`not marked ${list(w.grade)}`, 2);
  }
  if (e.lesser && r.extra.length > 0) r.clash.push(list(r.extra));
  return r;
}

const samePrice = (a: string | null | undefined, b: string | null) => Boolean(a) && b !== null && Number(b) > 0 && Math.abs(Number(a) / Number(b) - 1) <= 0.01;
const plainness = (a: Entry, b: Entry) => a.name.replace(/\s+/g, " ").trim().length - b.name.replace(/\s+/g, " ").trim().length || a.code.localeCompare(b.code);

/** One item under several SAP codes: the code invoices use. */
function twin(options: readonly Entry[], w: Words, ev: Evidence): Entry {
  const fits = (e: Entry) => (w.a.perKg && !w.a.size ? kindOf(e.unit) === "KG" : true);
  return [...options].sort((a, b) => Number(fits(b)) - Number(fits(a)) || ev.customer(b.code) - ev.customer(a.code) || (w.pack ? Number(b.pack === w.pack) - Number(a.pack === w.pack) : 0) || ev.anyone(b.code) - ev.anyone(a.code) || Number(ev.price(b.id) !== null) - Number(ev.price(a.id) !== null) || Number(/\bPER KG\b/i.test(b.name)) - Number(/\bPER KG\b/i.test(a.name)) || plainness(a, b))[0]!;
}

const MAX_SUGGESTIONS = 6;

export function matchOrderLine(index: OrderIndex, wording: OrderWording, ev: Evidence = NO_EVIDENCE): OrderMatch {
  const w = readOrder(index, wording);
  if (w.core.length === 0) return { product: null, score: 0, note: null, suggestions: [] };
  const pool = new Set<Entry>();
  for (const word of w.core) for (const e of index.byWord.get(word) ?? []) pool.add(e);
  const compared = [...pool].map((e) => ({ e, c: against(w, e) }));

  const suggestions = rank(index, w, compared, ev);
  const chosen = choose(w, compared, wording, ev);
  if (!chosen) return { product: null, score: suggestions[0]?.score ?? 0, note: null, suggestions };
  const notes = [...w.corrected, ...(chosen.note ? [chosen.note] : [])];
  const first: OrderSuggestion = { product: plain(chosen.e), score: chosen.score, why: chosen.note ?? "same product" };
  return { product: first.product, score: chosen.score, note: notes.length ? notes.join("; ") : null, suggestions: [first, ...suggestions.filter((s) => s.product.id !== chosen.e.id)].slice(0, MAX_SUGGESTIONS) };
}

type Row = { e: Entry; c: Compared };

function choose(w: Words, rows: readonly Row[], wording: OrderWording, ev: Evidence): { e: Entry; score: number; note: string | null } | null {
  const whole = rows.filter((r) => r.c.missing.length === 0 && r.c.clash.length === 0);
  const named = whole.filter((r) => r.c.extra.length === 0);
  const same = named.filter((r) => r.c.minor.length === 0 && r.c.open.length === 0);
  if (same.length > 0) {
    // "Potatoes 2Kg Net" on the order is the net, not the plain "Potatoes 2Kg".
    const least = Math.min(...same.map((r) => r.c.cost));
    return { e: twin(same.filter((r) => r.c.cost <= least + 0.01).map((r) => r.e), w, ev), score: 1, note: null };
  }

  const decide = (set: readonly Row[], score: number, note: (r: Row) => string | null) => {
    const families = new Map<string, Row[]>();
    for (const r of set) families.set(r.e.family, [...(families.get(r.e.family) ?? []), r]);
    const groups = [...families.values()];
    const pick = (g: Row[], why: string | null) => {
      const e = twin(g.map((r) => r.e), w, ev);
      return { e, score, note: [note(g.find((r) => r.e === e)!), why].filter(Boolean).join("; ") || null };
    };
    if (groups.length === 1) return pick(groups[0]!, null);
    const only = (test: (e: Entry) => boolean) => { const g = groups.filter((x) => x.some((r) => test(r.e))); return g.length === 1 ? g[0]! : null; };
    const customers = only((e) => ev.customer(e.code) > 0);
    if (customers) return pick(customers, "the one this customer is invoiced");
    const priced = only((e) => samePrice(wording.price, ev.price(e.id)));
    if (priced) return pick(priced, "the one at the price on the order");
    return null;
  };

  const minor = named.filter((r) => r.c.open.length === 0);
  if (minor.length > 0) {
    const least = Math.min(...minor.map((r) => r.c.cost));
    const best = minor.filter((r) => r.c.cost <= least + 0.01);
    const got = decide(best, 0.95, (r) => r.c.minor.join(", ") || null);
    if (got) return got;
    // Same item and size in different packs (net, pocket, packet): the one SAP invoices.
    const sold = best.filter((r) => ev.anyone(r.e.code) > 0);
    return sold.length > 0 && new Set(sold.map((r) => r.e.family)).size === 1 ? { e: twin(sold.map((r) => r.e), w, ev), score: 0.9, note: `${sold[0]!.c.minor.join(", ")}; the one SAP invoices` } : null;
  }
  if (named.length > 0) return decide(named, 0.85, (r) => r.c.open.join(", ") || null);

  // SAP's name carries one more word ("Everyday Mixed Veg 400G"): only with the same size, when it is the single
  // fresh product that fits and SAP really invoices it.
  if (w.a.size !== null && w.core.length >= 2) {
    const near = whole.filter((r) => r.e.fresh && r.c.extra.length === 1 && r.c.open.length === 0 && r.c.minor.length === 0);
    if (new Set(near.map((r) => r.e.family)).size === 1 && near.some((r) => ev.anyone(r.e.code) > 0)) return { e: twin(near.map((r) => r.e), w, ev), score: 0.8, note: `SAP's name adds "${list(near[0]!.c.extra)}"` };
  }
  return null;
}

function rank(index: OrderIndex, w: Words, rows: readonly Row[], ev: Evidence): OrderSuggestion[] {
  const total = (words: readonly string[]) => words.reduce((n, x) => n + index.weight(x), 0);
  const scored = rows.map(({ e, c }) => {
    const shared = total(w.core) - total(c.missing);
    let score = shared / (shared + total(c.missing) + 0.6 * total(c.extra));
    score += w.a.soft.some((x) => e.a.soft.includes(x)) ? 0.04 : 0;
    score -= 0.25 * c.clash.length + 0.04 * c.open.length + 0.02 * c.minor.length + (e.lesser ? 0.2 : 0);
    score += (e.fresh ? 0.12 : 0) + (ev.customer(e.code) > 0 ? 0.08 : ev.anyone(e.code) > 0 ? 0.04 : ev.price(e.id) !== null ? 0.02 : 0);
    const why = [...(c.missing.length ? [`SAP's name does not say "${list(c.missing)}"`] : []), ...c.clash, ...c.open, ...(c.extra.length && !e.lesser ? [`"${list(c.extra)}" is not on the order`] : []), ...c.minor];
    // First fresh produce that fits everything the order says; then the same item in another size or pack; then the rest.
    const fits = c.clash.length === 0 && c.extra.length <= 2;
    const tier = c.missing.length > 0 ? 2 : fits && e.fresh ? 0 : fits || e.fresh ? 1 : 2;
    return { e, tier, score: Math.max(0, Math.min(0.79, score * 0.8)), why: why.join("; ") || "same product" };
  });
  scored.sort((a, b) => a.tier - b.tier || b.score - a.score || ev.anyone(b.e.code) - ev.anyone(a.e.code) || plainness(a.e, b.e));
  // One row per item: twins show the code SAP invoices.
  const seen = new Set<string>();
  const out: OrderSuggestion[] = [];
  for (const s of scored) {
    if (out.length >= MAX_SUGGESTIONS) break;
    if (s.score < 0.2) continue;
    if (seen.has(s.e.family)) continue;
    seen.add(s.e.family);
    const e = twin(scored.filter((x) => x.e.family === s.e.family && Math.abs(x.score - s.score) < 0.15).map((x) => x.e), w, ev);
    out.push({ product: plain(e), score: Number(s.score.toFixed(3)), why: s.why });
  }
  return out;
}

const plain = (e: Entry): OrderProduct => ({ id: e.id, code: e.code, name: e.name, unit: e.unit, category: e.category });

// ---------------------------------------------------------------------------
// Learning

/** Equal keys = the same item in other words: what a confirmed wording is remembered under besides its exact text. */
export function wordingKey(index: OrderIndex, wording: OrderWording): string | null {
  const w = readOrder(index, wording);
  if (w.core.length === 0) return null;
  return [w.core.join(" "), w.grade.join(" "), w.a.size, w.a.perKg && !w.a.size, w.a.count, w.a.multipack, w.a.fraction, w.a.soft.join(" "), container(w.a)].join("|");
}

/** Two SAP codes for one item. */
export function sameItem(index: OrderIndex, a: string, b: string): boolean {
  const x = index.byId.get(a);
  const y = index.byId.get(b);
  return a === b || (x !== undefined && y !== undefined && x.family === y.family);
}

/**
 * Milestone 77: is this SAP item what the order asked for? True only when nothing but a detail differs (LOCAL, net
 * against packet). With `boxOfLoose`, a box of known weight answers for the same item ordered per kg.
 */
export function fitsProduct(index: OrderIndex, wording: string, orderUnit: string | null, product: { name: string; unit: string | null }, boxOfLoose = false): boolean {
  const w = readOrder(index, { text: wording, unit: orderUnit });
  if (w.core.length === 0) return false;
  const e = indexForOrders([{ id: "x", code: "x", category: null, ...product }]).entries[0]!;
  if (boxOfLoose && w.a.perKg && !w.a.size) w.a = { ...w.a, perKg: false, form: "BOX", size: e.a.size };
  const c = against(w, e);
  return c.missing.length === 0 && c.extra.length === 0 && c.clash.length === 0 && c.open.length === 0;
}

/** The words that name the item, without size, pack or grade. */
export const coreWords = (index: OrderIndex, text: string): string[] => readOrder(index, { text }).core;

/** Products that fit the words, one of which will be chosen: the ones worth reading a price for. */
export function fittingIds(index: OrderIndex, wording: OrderWording): string[] {
  const w = readOrder(index, wording);
  if (w.core.length === 0) return [];
  const rarest = w.core.map((x) => index.byWord.get(x) ?? []).sort((a, b) => a.length - b.length)[0]!;
  return rarest.filter((e) => { const c = against(w, e); return c.missing.length === 0 && c.clash.length === 0 && c.extra.length <= 1; }).map((e) => e.id);
}

/**
 * Does a remembered choice contradict the words on size, count, variety word or way of selling? A person may have
 * substituted once; that must not turn "1.5KG" into 500 g for ever. Different words alone are what learning is for.
 */
export function contradicts(index: OrderIndex, wording: OrderWording, productId: string): string | null {
  const e = index.byId.get(productId);
  if (!e) return "the product is no longer active";
  const c = against(readOrder(index, wording), e);
  return c.clash.length > 0 ? c.clash.join("; ") : null;
}
