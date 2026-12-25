/**
 * Milestone 51 -- ordered vs picked vs invoiced, per order line. Pure and client-safe.
 *
 * Two different gaps, kept apart:
 *   ordered - picked     a PICKING shortage. It already has its own follow-up (UnfulfilledDemand: customer
 *                        decisions, cancellations, substitutions, confirmed losses), which is shown here, not redone.
 *   picked - invoiced    an INVOICING difference. New in M51: a person records why (InvoiceDifferenceReason).
 * Nothing is classified automatically. Without a recorded reason a difference is "unexplained" -- never "out of
 * stock". The only automatic labels are the factual ones: not picked yet, awaiting the first invoice, fully
 * invoiced, invoiced in a different unit (not compared).
 *
 * Quantities are exact decimals compared as scaled integers (4 dp), never floats.
 */
export const DIFFERENCE_REASONS = [
  "AWAITING_FURTHER_INVOICE",
  "CUSTOMER_REDUCED_AT_INVOICING",
  "CUSTOMER_CANCELLED",
  "NOT_AVAILABLE_AT_INVOICING",
  "SUBSTITUTED_ON_INVOICE",
  "OMITTED_FROM_INVOICE",
  "INVOICING_CORRECTION",
  "ORDER_ENTRY_ERROR",
  "OTHER",
] as const;
export type DifferenceReason = (typeof DIFFERENCE_REASONS)[number];

export const REASON_LABELS: Record<DifferenceReason, string> = {
  AWAITING_FURTHER_INVOICE: "Still to be invoiced on another invoice",
  CUSTOMER_REDUCED_AT_INVOICING: "Customer asked for less",
  CUSTOMER_CANCELLED: "Customer cancelled the line",
  NOT_AVAILABLE_AT_INVOICING: "Not available when invoicing (confirmed)",
  SUBSTITUTED_ON_INVOICE: "Replaced by another product on the invoice",
  OMITTED_FROM_INVOICE: "Left off the invoice by mistake",
  INVOICING_CORRECTION: "Invoicing correction",
  ORDER_ENTRY_ERROR: "Order was captured wrongly",
  OTHER: "Other (see note)",
};

/** Reasons that need a written note, because the reason alone does not say enough. */
export const NOTE_REQUIRED: ReadonlySet<DifferenceReason> = new Set(["OTHER", "ORDER_ENTRY_ERROR", "SUBSTITUTED_ON_INVOICE"]);

export type LineStatus =
  | "NOT_PICKED"
  | "NOTHING_PICKED"
  | "AWAITING_INVOICE"
  | "FULLY_INVOICED"
  | "EXPLAINED"
  | "UNEXPLAINED"
  | "OVER_INVOICED"
  | "REASON_OUTDATED"
  | "UNIT_DIFFERS";

export const STATUS_LABELS: Record<LineStatus, string> = {
  NOT_PICKED: "Not picked yet",
  NOTHING_PICKED: "Nothing picked (see the picking shortage)",
  AWAITING_INVOICE: "Awaiting invoice",
  FULLY_INVOICED: "Fully invoiced",
  EXPLAINED: "Difference explained",
  UNEXPLAINED: "Difference not explained",
  OVER_INVOICED: "Invoiced more than picked",
  REASON_OUTDATED: "Quantities changed since the reason was given",
  UNIT_DIFFERS: "Invoiced in another unit -- not compared",
};

/** Statuses a person still has to act on. */
export const NEEDS_ATTENTION: ReadonlySet<LineStatus> = new Set(["UNEXPLAINED", "OVER_INVOICED", "REASON_OUTDATED", "UNIT_DIFFERS"]);

export type LatestReason = { reason: DifferenceReason; note: string | null; byName: string; at: string; pickedQuantity: string | null; invoicedQuantity: string };

export type LineInput = {
  orderLineId: string;
  lineNumber: number;
  description: string;
  sapItemCode: string | null;
  unit: string | null;
  ordered: string;
  /** Found quantity of the authorised picking, or null before picking is authorised. */
  picked: string | null;
  /** Sum over matched lines of invoices that are not cancelled. */
  invoiced: string;
  /** Units printed on those invoice lines. */
  invoiceUnits: string[];
  latest: LatestReason | null;
  /**
   * M57: the order went the invoice-first way -- nothing is picked in SalesFlow, the invoice is compared with the
   * ORDER. Then "not picked yet" never applies: a line left off an invoice is a difference to explain.
   */
  invoiceFirst?: boolean;
};

export type LineComparison = LineInput & {
  pickingGap: string | null;
  invoiceGap: string;
  status: LineStatus;
};

const SCALE = BigInt(10000);
export function scaled(v: string | null | undefined): bigint {
  if (v === null || v === undefined || v === "") return BigInt(0);
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(v.trim());
  if (!m) throw new Error(`Not a decimal: ${v}`);
  const n = BigInt(m[2]!) * SCALE + BigInt((m[3] ?? "").slice(0, 4).padEnd(4, "0"));
  return m[1] === "-" ? -n : n;
}
export function unscaled(n: bigint): string {
  const neg = n < BigInt(0);
  const a = neg ? -n : n;
  const frac = (a % SCALE).toString().padStart(4, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${a / SCALE}${frac ? `.${frac}` : ""}`;
}

const normUnit = (u: string | null) => (u ?? "").trim().toUpperCase();

export function compareLine(line: LineInput, orderHasInvoice: boolean): LineComparison {
  const ordered = scaled(line.ordered);
  const invoiced = scaled(line.invoiced);
  const picked = line.picked === null ? null : scaled(line.picked);
  const base = picked ?? ordered;
  const gap = base - invoiced;
  const out = (status: LineStatus): LineComparison => ({
    ...line,
    pickingGap: picked === null ? null : unscaled(ordered - picked),
    invoiceGap: unscaled(gap),
    status,
  });

  const unitDiffers = line.invoiceUnits.some((u) => normUnit(u) !== "" && normUnit(u) !== normUnit(line.unit));
  if (unitDiffers) return out("UNIT_DIFFERS");
  if (picked === null && invoiced === BigInt(0) && !line.invoiceFirst) return out("NOT_PICKED");
  if (picked === BigInt(0) && invoiced === BigInt(0)) return out("NOTHING_PICKED");
  if (gap === BigInt(0)) return out("FULLY_INVOICED");
  if (gap > BigInt(0) && !orderHasInvoice) return out("AWAITING_INVOICE");
  if (line.latest) {
    // A reason applies to the quantities it was given for; if picking or invoicing changed since, ask again.
    const same = scaled(line.latest.invoicedQuantity) === invoiced && (line.latest.pickedQuantity === null ? picked === null : picked !== null && scaled(line.latest.pickedQuantity) === picked);
    return out(same ? "EXPLAINED" : "REASON_OUTDATED");
  }
  return out(gap < BigInt(0) ? "OVER_INVOICED" : "UNEXPLAINED");
}

export type ReasonCheck = { ok: true; note: string | null } | { ok: false; message: string };

export function checkReasonInput(reason: string, noteRaw: string | null | undefined, status: LineStatus): ReasonCheck {
  if (!(DIFFERENCE_REASONS as readonly string[]).includes(reason)) return { ok: false, message: "Choose a reason from the list." };
  if (status === "FULLY_INVOICED" || status === "NOT_PICKED" || status === "NOTHING_PICKED" || status === "UNIT_DIFFERS") {
    return { ok: false, message: status === "UNIT_DIFFERS" ? "This line was invoiced in another unit; fix the unit on the invoice match first." : "There is no difference to explain on this line." };
  }
  const note = noteRaw?.trim() || null;
  if (note && note.length > 500) return { ok: false, message: "Keep the note under 500 characters." };
  if (NOTE_REQUIRED.has(reason as DifferenceReason) && (!note || note.length < 5)) return { ok: false, message: "This reason needs a short note saying what happened." };
  return { ok: true, note };
}
