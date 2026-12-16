/**
 * Selling-price reset -- pure decisions, no database.
 *
 * The reset replaces every selling price with one price book that all
 * customers use. Which sheet rows are loaded is decided here so it can be
 * tested on its own:
 *  - a row the matcher is certain of (same name as a product, or a name a
 *    person already confirmed on the Prices screen) is loaded;
 *  - otherwise a row named in a reviewed map file (SHEET_NAME,PRODUCT_CODE)
 *    is loaded against that product;
 *  - suggested-only rows are never loaded -- they are listed for a person;
 *  - two rows that land on the same product: the first row in the sheet
 *    wins and the other is listed, never silently dropped.
 */

export type ResetSheetRow = {
  rowNumber: number;
  name: string;
  price: string;
  status: "MATCHED" | "SUGGESTED" | "CHOOSE";
  productId: string | null;
};

export type ResetLoadRow = { rowNumber: number; name: string; price: string; productId: string; via: "MATCHED" | "MAP" };
export type ResetDuplicate = { rowNumber: number; name: string; price: string; keptName: string };

export type ResetSelection = {
  load: ResetLoadRow[];
  duplicates: ResetDuplicate[];
  /** Rows with no certain product and no map entry: finish on the Prices screen. */
  unmatched: ResetSheetRow[];
};

/** Case-, space- and punctuation-spacing-insensitive key for a sheet name ("APPLES CRISP PINK  1.5KG" == "Apples Crisp Pink 1.5kg"). */
export function sheetNameKey(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
}

/**
 * @param rows        planned sheet rows, in sheet order
 * @param mappedByKey sheetNameKey(SHEET_NAME) -> productId, from reviewed map files (already resolved to active products)
 */
export function selectResetRows(rows: readonly ResetSheetRow[], mappedByKey: ReadonlyMap<string, string>): ResetSelection {
  const load: ResetLoadRow[] = [];
  const duplicates: ResetDuplicate[] = [];
  const unmatched: ResetSheetRow[] = [];
  const keptNameByProduct = new Map<string, string>();

  for (const row of [...rows].sort((a, b) => a.rowNumber - b.rowNumber)) {
    let productId: string | null = null;
    let via: ResetLoadRow["via"] = "MATCHED";
    if (row.status === "MATCHED" && row.productId) {
      productId = row.productId;
    } else {
      const mapped = mappedByKey.get(sheetNameKey(row.name));
      if (mapped) {
        productId = mapped;
        via = "MAP";
      }
    }
    if (!productId) {
      unmatched.push(row);
      continue;
    }
    const kept = keptNameByProduct.get(productId);
    if (kept !== undefined) {
      duplicates.push({ rowNumber: row.rowNumber, name: row.name, price: row.price, keptName: kept });
      continue;
    }
    keptNameByProduct.set(productId, row.name);
    load.push({ rowNumber: row.rowNumber, name: row.name, price: row.price, productId, via });
  }
  return { load, duplicates, unmatched };
}

/** Parses a reviewed map file's records (header row first): SHEET_NAME,PRODUCT_CODE[,...]. Later files override earlier ones. */
export function parseMapRecords(records: readonly (readonly string[])[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of records.slice(1)) {
    const name = (r[0] ?? "").trim();
    const code = (r[1] ?? "").trim();
    if (name && code) out.set(sheetNameKey(name), code);
  }
  return out;
}
