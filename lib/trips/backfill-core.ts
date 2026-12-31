import { z } from "zod";

/**
 * Milestone 62 -- entering paper despatch sheets after the fact. Pure rules: the shape of the typed sheet file and
 * which rows may be used. Nothing here guesses: a doubtful row is left out with the reason shown.
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are YYYY-MM-DD.");
const name = z.string().trim().max(150);

const rowSchema = z
  .object({
    invoice: z.string().trim().regex(/^\d{0,9}$/, "Invoice numbers are digits only."),
    customer: z.string().trim().min(1),
    /** Written on the sheet as reversed: never dispatched. */
    reversed: z.boolean().optional(),
    /** The date written beside this row, when it is not the sheet's date. */
    date: day.optional(),
    /** A delivery date written beside this row. */
    delivered: day.optional(),
    /** Someone confirmed the goods did not reach the shop: never dispatched, and the trip no longer waits for it. */
    notDelivered: z.boolean().optional(),
    /** A doubt about this row. Delete the line once checked and the row is used. */
    hold: z.string().trim().min(1).optional(),
    /** M87: why no order may be made from this invoice by the command (its real order exists or is coming). */
    noCopy: z.string().trim().min(1).optional(),
  })
  .strict();

const sheetSchema = z
  .object({
    id: z.string().trim().regex(/^[A-Za-z0-9-]{3,60}$/, "A sheet id is letters, digits and dashes."),
    date: day,
    /** Blank when no truck is written on the sheet: the trip waits until someone says which one it was. */
    vehicle: z.string().trim().refine((v) => v === "" || v.length >= 3, "A registration number has at least 3 characters."),
    driver: name.min(1),
    /** Blank until someone says who it was: a trip cannot be recorded without an assistant. */
    assistant: name,
    secondAssistant: name.optional(),
    loaderChecker: z.string().trim().max(80).optional(),
    /** Route names as under Routes & costs. Left out: worked out from the delivery places. */
    routes: z.array(z.string().trim().min(1)).optional(),
    nightsAway: z.number().int().min(0).max(60).optional(),
    /** The truck has left and nothing is known about the deliveries yet: only the departure is recorded. */
    onTheRoad: z.boolean().optional(),
    note: z.string().trim().max(500).optional(),
    /** M88: what the paper does not say and the office filled in. Written in the trip's notes, so it is never taken for what the sheet says. */
    assignedByOffice: z.string().trim().min(1).max(300).optional(),
    rows: z.array(rowSchema).min(1),
  })
  .strict();

export const sheetFileSchema = z
  .object({
    hiredTrucks: z.array(z.string().trim().min(3)),
    /** Cash a hired truck's crew gets besides the hire, fuel and assistant allowance. */
    hiredTrucksAlsoGet: z.array(z.enum(["TOLLS", "MEALS", "ACCOMMODATION"])).default([]),
    sheets: z.array(sheetSchema).min(1),
  })
  .strict()
  .superRefine((v, ctx) => {
    const ids = v.sheets.map((s) => s.id);
    for (const id of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) ctx.addIssue({ code: "custom", message: `Two sheets have the id ${id}.` });
  });

export type SheetFile = z.infer<typeof sheetFileSchema>;
export type Sheet = SheetFile["sheets"][number];
export type SheetRow = Sheet["rows"][number];

export const plate = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const invoiceDigits = (docNum: string) => docNum.replace(/\D/g, "");

export type RowDecision = { row: SheetRow; skip: string | null };

/** Which rows of each sheet may be used, judged from the whole file: the same invoice on two sheets is used on neither. */
export function decideRows(sheets: readonly Sheet[]): Map<string, RowDecision[]> {
  const sheetsOf = new Map<string, Set<string>>();
  for (const s of sheets) for (const r of s.rows) if (r.invoice && !r.reversed && !r.notDelivered) sheetsOf.set(r.invoice, (sheetsOf.get(r.invoice) ?? new Set()).add(s.id));
  return new Map(
    sheets.map((s) => {
      const seen = new Set<string>();
      return [
        s.id,
        s.rows.map((row) => {
          let skip: string | null = null;
          const others = [...(sheetsOf.get(row.invoice) ?? [])].filter((id) => id !== s.id);
          if (row.reversed) skip = "marked reversed on the sheet";
          else if (row.notDelivered) skip = "not delivered: not put on the trip (its invoice still needs reversing or crediting in SAP)";
          else if (!row.invoice) skip = "no invoice number on the sheet";
          else if (seen.has(row.invoice)) skip = "written twice on this sheet (counted once)";
          else if (others.length) skip = `also on sheet ${others.join(", ")}: delete it from the sheet that is wrong`;
          else if (row.hold) skip = `held: ${row.hold}`;
          if (row.invoice && !row.reversed && !row.notDelivered) seen.add(row.invoice);
          return { row, skip };
        }),
      ];
    })
  );
}

const DIRECTIONS = ["north", "south", "east", "west"];
const words = (v: string) => v.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * A second check on a handwritten number: the customer written beside it must be the order's customer or place.
 * "TM Chinhoyi South" needs "Chinhoyi" (compared on its first five letters) and must not meet "Chinhoyi North".
 */
export function customerMatches(written: string, orderPlace: string): boolean {
  const wanted = words(written).filter((w) => !["tm", "the", "allo", "pvt", "ltd", ...DIRECTIONS].includes(w) && w.length >= 3);
  const have = words(orderPlace);
  const joined = have.join(" ");
  if (!wanted.some((w) => joined.includes(w.slice(0, 5)))) return false;
  const direction = words(written).find((w) => DIRECTIONS.includes(w));
  const theirs = have.filter((w) => DIRECTIONS.includes(w));
  return !direction || theirs.length === 0 || theirs.includes(direction);
}

/** The sheets carry no time of day: departure is recorded as 06:00 Harare, delivery and return as 18:00. */
export const departureInstant = (isoDay: string) => new Date(`${isoDay}T06:00:00+02:00`);
export const deliveryInstant = (isoDay: string) => new Date(`${isoDay}T18:00:00+02:00`);

/** When an order on a sheet left and was delivered, from the dates written beside its rows. */
export function rowDates(sheet: Pick<Sheet, "date">, rows: readonly Pick<SheetRow, "date" | "delivered">[]): { left: string; delivered: string } {
  const left = rows.map((r) => r.date ?? sheet.date).sort()[0] ?? sheet.date;
  const delivered = rows.map((r) => r.delivered ?? sheet.date).sort().at(-1) ?? sheet.date;
  return { left, delivered: delivered < left ? left : delivered };
}
