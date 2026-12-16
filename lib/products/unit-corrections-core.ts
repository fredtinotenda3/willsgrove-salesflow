import { parseCsvRecords, stripBom } from "@/lib/csv-parser";
import { costUnitMatches } from "@/lib/costs/line-cost-math";

export type UnitCorrection = { code: string; from: string; to: string };
export type ParsedCorrections = { rows: UnitCorrection[]; errors: string[] };

const UNIT = /^[A-Z0-9/.-]{1,12}$/;

/** Reads the corrections file: CODE, OLD UNIT, NEW UNIT are required; other columns are for people. */
export function parseUnitCorrections(text: string): ParsedCorrections {
  const records = parseCsvRecords(stripBom(text));
  const errors: string[] = [];
  if (records.length < 2) return { rows: [], errors: ["The file needs a header and at least one row."] };
  const head = records[0].map((h) => h.trim().toUpperCase());
  const at = (name: string) => head.indexOf(name);
  const [c, f, t] = [at("CODE"), at("OLD UNIT"), at("NEW UNIT")];
  if (c < 0 || f < 0 || t < 0) return { rows: [], errors: ["Columns CODE, OLD UNIT and NEW UNIT are required."] };
  const rows: UnitCorrection[] = [];
  const seen = new Set<string>();
  records.slice(1).forEach((r, i) => {
    if (r.every((x) => x.trim() === "")) return;
    const row: UnitCorrection = { code: (r[c] ?? "").trim(), from: (r[f] ?? "").trim().toUpperCase(), to: (r[t] ?? "").trim().toUpperCase() };
    if (!row.code || !UNIT.test(row.from) || !UNIT.test(row.to)) return void errors.push(`Row ${i + 2}: needs a code and two valid units.`);
    if (row.from === row.to) return void errors.push(`Row ${i + 2}: old and new unit are the same.`);
    if (seen.has(row.code)) return void errors.push(`Row ${i + 2}: code ${row.code} appears twice.`);
    seen.add(row.code);
    rows.push(row);
  });
  return { rows, errors };
}

export type ProductUnitState = { id: string; code: string; unit: string | null; costUnits: string[] };
export type UnitCorrectionPlan = {
  apply: { id: string; code: string; from: string; to: string; costsLeftInOtherUnit: boolean }[];
  alreadyCorrect: string[];
  differs: { code: string; found: string | null; expected: string }[];
  notFound: string[];
};

/** Only a product that still holds exactly the old unit is changed; anything else is reported and left alone. */
export function planUnitCorrections(rows: readonly UnitCorrection[], products: ReadonlyMap<string, ProductUnitState>): UnitCorrectionPlan {
  const plan: UnitCorrectionPlan = { apply: [], alreadyCorrect: [], differs: [], notFound: [] };
  for (const r of rows) {
    const p = products.get(r.code);
    if (!p) { plan.notFound.push(r.code); continue; }
    const cur = (p.unit ?? "").trim().toUpperCase();
    if (cur === r.to) plan.alreadyCorrect.push(r.code);
    else if (cur === r.from) plan.apply.push({ id: p.id, code: r.code, from: r.from, to: r.to, costsLeftInOtherUnit: p.costUnits.some((u) => !costUnitMatches(u, r.to)) });
    else plan.differs.push({ code: r.code, found: p.unit, expected: r.from });
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Unit from the word a product name ends with ("... 4Kg Poc", "... 1Kg Net", "... 18Kg Box")
// ---------------------------------------------------------------------------

const TRAILING_UNITS: Readonly<Record<string, string>> = {
  POC: "POC", NET: "NET", BOX: "BOX", BOXES: "BOX", TRAY: "TRAY", PNT: "PNT", PUNNET: "PNT", PTN: "PNT", BUNCH: "BUNCH",
  SATCHET: "SATCHET", SACHET: "SATCHET", HEAD: "HEAD", PKT: "PKT", PAC: "PKT", PACK: "PKT", PACKS: "PKT", PK: "PKT", BAG: "BAG", BAGS: "BAG",
};
const WEIGHT_TOKEN = /^\d+(?:\.\d+)?(?:kg|g)$/i;
const KG_TOKEN = /^\d+(?:\.\d+)?kgs?$/i;

/**
 * The unit a product is sold in when its name ENDS with a selling word. Returns null when the name does not
 * end with one, or when the word is a multi-pack count ("20 pk", "6 Pack", "4Pk") or a net-weight note
 * ("118g net"), which describe the contents, not the selling unit.
 */
export function unitFromTrailingWord(name: string, currentUnit: string | null): string | null {
  const tokens = name.trim().split(/\s+/).filter((t) => !/^[-/&(]*$/.test(t));
  if (tokens.length < 2) return null;
  const raw = tokens[tokens.length - 1];
  const prev = tokens[tokens.length - 2] ?? "";
  const word = raw.replace(/[^A-Za-z]/g, "").toUpperCase();
  const unit = TRAILING_UNITS[word];
  if (!unit) return null;
  if (/^\d/.test(raw)) return null; // "5pack", "4Pk": a count of items
  if (/^\d+$/.test(prev) && unit !== "BOX") return null; // "20 pk", "6 Pack"
  const cur = (currentUnit ?? "").trim().toUpperCase();
  if (unit === "NET" && !(KG_TOKEN.test(prev) || (cur === "KG" && WEIGHT_TOKEN.test(prev)))) return null;
  if (cur === "KG") return unit;
  // An item already marked EA changes only when the name says a whole-kilo pack ("2Kg Pac").
  if (cur === "EA" && KG_TOKEN.test(prev)) return unit;
  return null;
}
