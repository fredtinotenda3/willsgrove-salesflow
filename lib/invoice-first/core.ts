/**
 * Milestone 57 -- the invoice-first flow. Pure and client-safe.
 *
 * Invoicing happens in SAP BEFORE delivery, so SalesFlow no longer asks the warehouse to type found quantities:
 *
 *   1. Send to invoicing   one action prints the Warehouse Assembly Form and the SAP Invoice Handover together.
 *                          The warehouse fills the paper form and hands it to the invoicing team, who invoice
 *                          in SAP from both documents. The order now waits for its SAP invoice.
 *   2. Compare             the SAP invoice (found by the customer's PO) is compared line by line with the order.
 *                          Every difference needs a reason (the M51 reasons). Confirming the comparison is the
 *                          step that used to be "record found quantities"; a shortfall whose reason is "not
 *                          available when invoicing" becomes a lost sale there and then, before delivery.
 *   3. Dispatch            a compared order waits on the ready-to-dispatch list by delivery date. It goes on a
 *                          trip, or is marked delivered without one (customer collected / own transport).
 *   4. Settle              unchanged: delivery outcome, claims for rejected products, trip settlement.
 *
 * Orders that were already in picking when this shipped keep the old basis (picked AND invoiced) until they are
 * done; the basis is decided per order from what was actually recorded, never guessed.
 */

export type DispatchBasis =
  /** Before M57: dispatchable = min(authorised found, invoiced) - dispatched. */
  | "PICKED_AND_INVOICED"
  /** M57: the order was compared with its invoice; dispatchable = invoiced - dispatched. */
  | "COMPARED_INVOICE"
  /** M57: sent to invoicing but not compared yet -- nothing may leave. */
  | "AWAITING_COMPARISON";

export type InvoiceFirstFacts = { sentToInvoicingAt: Date | string | null; comparedAt: Date | string | null };

export function dispatchBasis(f: InvoiceFirstFacts): DispatchBasis {
  if (!f.sentToInvoicingAt) return "PICKED_AND_INVOICED";
  return f.comparedAt ? "COMPARED_INVOICE" : "AWAITING_COMPARISON";
}

/** The quantity that may have left in total under a basis, as scaled integers. */
export function coveredQuantity(basis: DispatchBasis, picked: bigint, invoiced: bigint): bigint {
  if (basis === "AWAITING_COMPARISON") return BigInt(0);
  if (basis === "COMPARED_INVOICE") return invoiced;
  return invoiced < picked ? invoiced : picked;
}

/** Order statuses from which an order can be sent to invoicing (received or left in picking, not yet at invoicing, not closed). */
export const SENDABLE_STATUSES: ReadonlySet<string> = new Set(["RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED", "PICKING"]);

/**
 * M58 -- every order still waiting to be compared with its SAP invoice, whatever stage it had reached before
 * comparison replaced picking. Comparison can be confirmed for any of them once an invoice is on file.
 * Not here: drafts, portal orders nobody has accepted, and cancelled or rejected orders.
 */
export const COMPARABLE_STATUSES = ["RECEIVED", "PENDING_VERIFICATION", "READY_FOR_APPROVAL", "APPROVED", "PICKING", "READY_TO_INVOICE"] as const;

/** M67: the same problems line by line, so a page or a notification can point at the exact line. */
export function lineProblems(l: { productId: string | null; sapItemCodeSnapshot: string | null; unit: string | null; quantity: string | null; unitPrice: string | null }): string[] {
  const positive = (v: string | null) => v !== null && Number(v) > 0;
  const out: string[] = [];
  if (!l.productId && !l.sapItemCodeSnapshot) out.push("choose the SAP product");
  if (!positive(l.quantity)) out.push("enter the quantity");
  if (!l.unit || l.unit.trim() === "") out.push("enter the unit");
  if (!positive(l.unitPrice)) out.push("enter the price");
  return out;
}

/** Problems with the prices and units of an order's lines, in words. Nothing may be sent or printed until none remain. */
export function priceAndUnitBlockers(lines: readonly { lineNumber: number; unit: string | null; quantity: string | null; unitPrice: string | null }[]): string[] {
  const numbers = (list: number[]) => `line${list.length === 1 ? "" : "s"} ${list.map((n) => `#${n}`).join(", ")}`;
  const positive = (v: string | null) => v !== null && Number(v) > 0;
  const out: string[] = [];
  const price = lines.filter((l) => !positive(l.unitPrice)).map((l) => l.lineNumber);
  const unit = lines.filter((l) => !l.unit || l.unit.trim() === "").map((l) => l.lineNumber);
  const qty = lines.filter((l) => !positive(l.quantity)).map((l) => l.lineNumber);
  if (price.length > 0) out.push(`Enter the unit price on ${numbers(price)}.`);
  if (unit.length > 0) out.push(`Enter the unit on ${numbers(unit)}.`);
  if (qty.length > 0) out.push(`Enter a quantity above zero on ${numbers(qty)}.`);
  return out;
}

export type InvoiceFirstStage = "NOT_SENT" | "AWAITING_INVOICE" | "AWAITING_COMPARISON" | "COMPARED";

export function invoiceFirstStage(f: InvoiceFirstFacts & { hasInvoice: boolean }): InvoiceFirstStage {
  if (!f.sentToInvoicingAt) return "NOT_SENT";
  if (f.comparedAt) return "COMPARED";
  return f.hasInvoice ? "AWAITING_COMPARISON" : "AWAITING_INVOICE";
}

export const STAGE_LABELS: Record<Exclude<InvoiceFirstStage, "NOT_SENT">, string> = {
  AWAITING_INVOICE: "Waiting for SAP invoice",
  AWAITING_COMPARISON: "Waiting for comparison",
  COMPARED: "Ready to dispatch",
};

/**
 * Line statuses that block confirming a comparison: a person must act first. "Awaiting invoice" cannot occur once
 * an invoice is on file; "fully invoiced" and "explained" pass.
 */
export const BLOCKING_LINE_STATUSES: ReadonlySet<string> = new Set(["UNEXPLAINED", "OVER_INVOICED", "REASON_OUTDATED", "UNIT_DIFFERS"]);

/**
 * Which recorded reasons turn a shortfall into a lost sale at comparison. Only the confirmed "not available when
 * invoicing" (stock or quality) does: a customer reducing or cancelling is the customer's decision, a substitution
 * was still a sale, and corrections or entry errors were never demand. Nothing is classified automatically -- the
 * reason is always a person's choice.
 */
export const LOST_SALE_REASONS: ReadonlySet<string> = new Set(["NOT_AVAILABLE_AT_INVOICING"]);

export type DeliveryMethod = "CUSTOMER_COLLECTED" | "OWN_TRANSPORT";
export const DELIVERY_METHOD_LABELS: Record<DeliveryMethod, string> = {
  CUSTOMER_COLLECTED: "Customer collected",
  OWN_TRANSPORT: "Delivered by our own transport, no trip recorded",
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Today's calendar date in Harare (UTC+2, no daylight saving). */
export function harareToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 2 * 3600 * 1000).toISOString().slice(0, 10);
}

/**
 * A delivery date for "delivered without a trip": a real date, not in the future (Harare), and not more than 60
 * days back -- an older hand-over belongs to a correction, not a fresh record. Returns the instant stored as the
 * departure/delivery moment: 12:00 Harare on that day, so the calendar day survives any timezone rendering.
 */
export function deliveredOnInstant(value: string, now: Date = new Date()): { ok: true; at: Date } | { ok: false; message: string } {
  if (!DATE_RE.test(value)) return { ok: false, message: "Enter the date it was delivered or collected." };
  const at = new Date(`${value}T10:00:00.000Z`);
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== value) return { ok: false, message: "That date does not exist." };
  const today = harareToday(now);
  if (value > today) return { ok: false, message: "The delivery date cannot be in the future." };
  const oldest = new Date(new Date(`${today}T00:00:00.000Z`).getTime() - 60 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  if (value < oldest) return { ok: false, message: "That is more than 60 days ago; record it as a correction instead." };
  return { ok: true, at };
}
