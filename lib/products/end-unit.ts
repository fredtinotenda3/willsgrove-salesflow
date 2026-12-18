/**
 * Milestone 34 -- a product's unit is the unit word at the END of its SAP description (business rule):
 *   "Apple Top Red Per Kg" -> KG     "Apples Fuji Mk4 18Kg Box" -> BOX     "Oranges 2Kg Net" -> NET
 *   "Oranges 4Kg Poc" -> POC         "Grapes White Pnt 500G" -> PNT        "Celery Bunch" -> BUNCH
 *   "Apples G/Smith 8 X 1.5Kg Econo" -> BOX  (an "N X weight" multi-pack is always a box)
 *   "Apples Fuji 1.5Kg", "Strawberries 250G", "Apples Top Red 6's" -> EA  (a fixed-size pack ends in its size/count:
 *   one each = one pack; price and cost are per pack)
 * Trailing words that are not units (Econo, Large, Generic, Local, Imported...) are skipped; a sachet/satchet is a
 * pack (PKT). A description with no unit word anywhere at its end gives null -- the catalogue unit is then kept and
 * nothing is guessed.
 */

const UNIT_WORDS: Record<string, string> = {
  KG: "KG", KGS: "KG", KILO: "KG", KILOS: "KG", PERKG: "KG",
  PNT: "PNT", PNTS: "PNT", PUNNET: "PNT", PUNNETS: "PNT", PTN: "PNT", PNNT: "PNT", PNP: "PNT",
  PKT: "PKT", PKTS: "PKT", PKS: "PKT", PACK: "PKT", PACKS: "PKT", PAC: "PKT", PACKET: "PKT", PACKETS: "PKT", SATCHET: "PKT", SACHET: "PKT",
  BOX: "BOX", BOXES: "BOX", CRATE: "BOX",
  NET: "NET", NETS: "NET",
  POC: "POC", POCKET: "POC", POCKETS: "POC",
  TRAY: "TRAY", TRAYS: "TRAY",
  BUNCH: "BUNCH", BUNCHES: "BUNCH", BNC: "BUNCH",
  HEAD: "HEAD", HEADS: "HEAD",
  EACH: "EA", EA: "EA",
  BAG: "BAG", BAGS: "BAG",
  TUB: "TUB", TUBS: "TUB",
};

/** Words that may follow the unit without changing it ("Leeks Bunch Large", "Grapes Red Seedless J/P"). */
const TRAILING_NOISE = new Set(["ECONO", "ECON", "LARGE", "LGE", "SMALL", "MEDIUM", "GENERIC", "LOCAL", "IMPORTED", "IMP", "ORGANIC", "LOOSE", "LSE", "MK4", "J", "P", "JP", "FRESH", "PREMIUM", "SELECT"]);

/** Units that hold many items (a case): a count before them ("x 10 Tray") does not make them one item. */
const CASE_UNITS = new Set(["BOX", "TRAY", "NET", "POC"]);

const SIZE = /^\d+(\.\d+)?(G|GR|GRS|KG|KGS|ML|MLS|L|LT)$/;
const COUNT = /^\d+(S|PK)$/;

export function endUnit(description: string): string | null {
  const t = description.toUpperCase();
  // "8 X 1.5Kg", "4 x 500G": N packs of a stated weight/volume is a case (not "440x70m" foil).
  if (/\b\d+\s*X\s*\d+(\.\d+)?\s*(KG|KGS|G|GR|ML|L)\b/.test(t)) return "BOX";
  // Keep "1.5KG", "6'S"; split everything else into words.
  const words = t.replace(/(\d)\s+(G|GR|KG|KGS|ML|MLS|L)\b/g, "$1$2").replace(/(\d)'S\b/g, "$1S").split(/[^A-Z0-9.]+/).filter(Boolean);
  // "Per Kg" / "P/Kg" / "/Kg" at the end
  const clean = (w: string) => w.replace(/\.+$/, "");
  for (let i = words.length - 1, skipped = 0; i >= 0 && skipped <= 2; i--) {
    const w = clean(words[i]);
    if (UNIT_WORDS[w]) {
      // "20 Bags", "6 Pack": a count of items inside one pack, not the selling unit.
      if (i > 0 && /^\d+$/.test(clean(words[i - 1])) && !CASE_UNITS.has(UNIT_WORDS[w])) return "EA";
      return UNIT_WORDS[w];
    }
    if (SIZE.test(w) || COUNT.test(w)) {
      // "Mangoes Tray 4kg", "Pears Forelle J/Pack Box 9Kg": a case word just before the size is the unit. Not for a
      // count ("Tea Bags 160S") or a pack word ("tea bag 250g"): those are one pack of goods.
      const before = i > 0 && SIZE.test(w) ? UNIT_WORDS[clean(words[i - 1])] : undefined;
      if (before && CASE_UNITS.has(before)) return before;
      return "EA";
    }
    if (TRAILING_NOISE.has(w) || /^C\d+$/.test(w)) { skipped++; continue; }
    return null;
  }
  return null;
}

/** The unit a product is sold and costed in: its end unit, else the catalogue unit. */
export function productUnit(p: { name: string; unit: string | null }): string | null {
  return endUnit(p.name) ?? (p.unit ? p.unit.trim().toUpperCase() : null);
}

/**
 * A catalogue unit change worth making: the end unit differs from the catalogue unit in a way that changes costing
 * (KG vs pack vs box, HEAD/BUNCH/NET/TRAY vs each...). Pack synonyms the cost rule already treats as one unit
 * (EA = PKT = PNT ...) are left as they are, so nothing changes only cosmetically.
 */
export type UnitFix = { id: string; code: string; name: string; from: string | null; to: string };

export function planEndUnitFixes(products: readonly { id: string; code: string; name: string; unit: string | null }[], sameForCosting: (a: string, b: string) => boolean): { fixes: UnitFix[]; unknown: number; alreadyRight: number } {
  const fixes: UnitFix[] = [];
  let unknown = 0;
  let alreadyRight = 0;
  for (const p of products) {
    const to = endUnit(p.name);
    if (!to) { unknown++; continue; }
    const from = p.unit ? p.unit.trim().toUpperCase() : null;
    if (from && (from === to || sameForCosting(from, to))) { alreadyRight++; continue; }
    fixes.push({ id: p.id, code: p.code, name: p.name, from, to });
  }
  return { fixes, unknown, alreadyRight };
}
