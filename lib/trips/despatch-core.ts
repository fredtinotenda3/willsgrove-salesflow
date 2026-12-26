import { z } from "zod";

/**
 * Milestone 60 -- the Despatch Sheet and the diesel budget. Pure rules, safe in client components.
 *
 * The sheet mirrors the paper one the loaders already use: Date, Loader/Checker, Driver, Vehicle Reg,
 * then one row per invoice (Returned, Bins Loaded, Returned). What is ticked here records what was
 * written on the sheet; it never changes a delivery, a claim, stock or revenue.
 */

export const MAX_SHEET_ROWS = 100;
/** The paper sheet has this many numbered rows; the printout keeps them for hand-written additions. */
export const PRINT_ROWS = 17;

export const litresText = z.string().trim().regex(/^(\d{1,5}(\.\d)?)?$/, "Litres are a number such as 200 or 150.5.").refine((v) => v === "" || Number(v) > 0, "Litres must be more than zero.");

/** Upper-case, single spaces: the same invoice number typed two ways is one invoice. */
export const normaliseInvoiceNumber = (v: string) => v.trim().replace(/\s+/g, " ").toUpperCase();

const rowSchema = z.object({
  invoiceNumber: z.string().transform(normaliseInvoiceNumber).pipe(z.string().min(1, "Every row needs an invoice number.").max(40)),
  customerName: z.string().trim().max(160).default(""),
  /** True for a row typed by hand: an invoice on the truck that has no order in SalesFlow. */
  extra: z.boolean(),
  returned: z.boolean().nullable(),
  binsLoaded: z.number().int().min(0).max(9999).nullable(),
  binsReturned: z.boolean().nullable(),
});

export const despatchSheetSchema = z
  .object({
    /** The trip's updatedAt the page was loaded with: a sheet saved over someone else's change is refused. */
    version: z.string().min(1),
    loaderChecker: z.string().trim().max(80).default(""),
    plannedDieselLitres: litresText.default(""),
    rows: z.array(rowSchema).max(MAX_SHEET_ROWS),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.rows.forEach((r, i) => {
      if (seen.has(r.invoiceNumber)) ctx.addIssue({ code: "custom", path: ["rows", i, "invoiceNumber"], message: `Invoice ${r.invoiceNumber} is on the sheet twice.` });
      seen.add(r.invoiceNumber);
      if (r.extra && r.customerName.length < 2) ctx.addIssue({ code: "custom", path: ["rows", i, "customerName"], message: `Say which customer invoice ${r.invoiceNumber} is for.` });
    });
  });
export type DespatchSheetInput = z.infer<typeof despatchSheetSchema>;

export type SheetMarks = { returned: boolean | null; binsLoaded: number | null; binsReturned: boolean | null };
export type SheetRow = SheetMarks & { invoiceNumber: string; customerName: string; extra: boolean };
export type StoredRow = SheetRow;

/**
 * The rows of a trip's sheet: the SalesFlow invoices on the trip (with anything already marked against
 * them), then the hand-typed ones. A stored mark for an invoice that has since left the trip is not
 * shown. A hand-typed invoice that SalesFlow now holds on this trip becomes the SalesFlow row.
 */
export function buildSheetRows(onTrip: readonly { invoiceNumber: string; customerName: string }[], stored: readonly StoredRow[]): SheetRow[] {
  const marks = new Map(stored.map((s) => [s.invoiceNumber, s]));
  const listed = new Set<string>();
  const rows: SheetRow[] = [];
  for (const inv of onTrip) {
    const key = normaliseInvoiceNumber(inv.invoiceNumber);
    if (listed.has(key)) continue;
    listed.add(key);
    const m = marks.get(key);
    rows.push({ invoiceNumber: key, customerName: inv.customerName, extra: false, returned: m?.returned ?? null, binsLoaded: m?.binsLoaded ?? null, binsReturned: m?.binsReturned ?? null });
  }
  for (const s of stored) if (s.extra && !listed.has(s.invoiceNumber)) rows.push({ ...s });
  return rows;
}

export type DieselCheck = {
  budget: string | null;
  /** Litres recorded on the settlement; null until the trip is settled. */
  recorded: string | null;
  /** recorded - budget; null when either is unknown or a fuel line has no litres. */
  difference: string | null;
  note: string | null;
};

/** The budget is never shown as actual: without settlement litres there is no actual figure. */
export function checkDiesel(budget: string | null, fuelLines: readonly { litres: string | null }[] | null): DieselCheck {
  if (fuelLines === null) return { budget, recorded: null, difference: null, note: "Actual litres are recorded at settlement." };
  if (fuelLines.length === 0) return { budget, recorded: null, difference: null, note: "No fuel line on the settlement." };
  const withLitres = fuelLines.filter((l) => l.litres !== null);
  if (withLitres.length === 0) return { budget, recorded: null, difference: null, note: "The settlement has fuel but no litres." };
  const tenths = withLitres.reduce((s, l) => s + Math.round(Number(l.litres) * 10), 0);
  const recorded = (tenths / 10).toFixed(1);
  if (withLitres.length < fuelLines.length) return { budget, recorded, difference: null, note: "Some fuel lines have no litres, so this total is not complete." };
  return { budget, recorded, difference: budget === null ? null : ((tenths - Math.round(Number(budget) * 10)) / 10).toFixed(1), note: null };
}

/**
 * The diesel budget for the chosen routes: the largest one, never the sum -- one run to two places on
 * the way (e.g. Mutare and Chipinge) does not burn both full figures. Null when no chosen route has one.
 */
export function suggestDieselLitres(routes: readonly { id: string; name: string; dieselLitres?: string | null }[], routeIds: readonly string[]): { litres: string; route: string } | null {
  let best: { litres: string; route: string } | null = null;
  for (const r of routes) {
    if (!routeIds.includes(r.id) || !r.dieselLitres) continue;
    if (!best || Number(r.dieselLitres) > Number(best.litres)) best = { litres: r.dieselLitres, route: r.name };
  }
  return best;
}
