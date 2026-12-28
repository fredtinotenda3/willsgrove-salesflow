import { z } from "zod";
import { CLAIM_LINE_REASON_CATEGORIES, CLAIM_LINE_REASON_CATEGORY_LABELS } from "@/lib/invoice-claims/validation";

/**
 * Milestone 68 -- what a customer may say about a delivery (pure; used by the form and the server).
 *
 * A quantity problem uses the same standard claim reasons as staff, except the price claim: a wrong price does not
 * send goods back, so it is its own box (the price the customer expected) and never touches the accepted quantity.
 */
export const RECEIPT_REASONS = CLAIM_LINE_REASON_CATEGORIES.filter((c) => c !== "PRICING_DISPUTE").map((c) => ({ value: CLAIM_LINE_REASON_CATEGORY_LABELS[c], hint: HINTS()[c] ?? "" }));
function HINTS(): Partial<Record<(typeof CLAIM_LINE_REASON_CATEGORIES)[number], string>> {
  return { QUALITY_ISSUE: "Poor quality or damaged", SHORT_DELIVERY: "It did not arrive", OVERSUPPLY: "More than ordered", EXPIRED_PRODUCT: "Expired", NO_BARCODE: "No barcode", BARCODE_SCANNING_ISSUE: "Barcode does not scan", DUPLICATE_ENTRY: "Sent twice" };
}
const REASON_VALUES = RECEIPT_REASONS.map((r) => r.value);

const decimal = z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, "Enter a number, for example 12 or 12.5.");
const problem = {
  problemQuantity: decimal.default("0"),
  reason: z.string().refine((v) => REASON_VALUES.includes(v), "Choose a reason from the list.").nullish(),
  note: z.string().trim().max(500).nullish(),
  /** The price the customer expected, when the invoiced price is wrong. */
  expectedPrice: decimal.nullish(),
};

export const confirmDeliverySchema = z.object({
  receivedBy: z.string().trim().max(120).nullish(),
  lines: z.array(z.object({ dispatchLineId: z.string().min(1).max(64), ...problem })).min(1).max(500),
});
export type ConfirmDeliveryInput = z.infer<typeof confirmDeliverySchema>;

export const raiseClaimSchema = z.object({
  /** Made by the form once, so a retry of the same submission never creates a second claim. */
  key: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  lines: z.array(z.object({ invoiceLineId: z.string().min(1).max(64), ...problem })).max(500),
});
export type RaiseClaimInput = z.infer<typeof raiseClaimSchema>;

type ProblemLine = { problemQuantity: string; reason?: string | null; note?: string | null; expectedPrice?: string | null };

/** What is wrong with one line as typed, in words; null when it can be sent. `max` = the most that can be claimed. */
export function lineProblem(line: ProblemLine, max: string, invoicePrice?: string | null): string | null {
  const text = line.problemQuantity.trim() || "0";
  if (!/^\d{1,12}(\.\d{1,4})?$/.test(text)) return "enter a number";
  const quantity = Number(text);
  if (quantity > Number(max)) return `the problem quantity cannot be more than ${Number(max)}`;
  if (quantity > 0 && !line.reason) return "choose what was wrong";
  if (quantity === 0 && line.reason) return "enter how many had this problem";
  const price = line.expectedPrice?.trim();
  if (price) {
    if (!/^\d{1,12}(\.\d{1,4})?$/.test(price) || Number(price) <= 0) return "enter the price you expected";
    if (quantity >= Number(max)) return "nothing was kept, so there is no price to claim";
    if (invoicePrice && Number(price) >= Number(invoicePrice)) return "the price you expected must be below the invoiced price";
  }
  return null;
}

/** Statuses after which nothing more is expected on a claim. */
export const DECIDED_CLAIM_STATUSES = ["RESOLVED", "REJECTED", "CLOSED"] as const;

/** Customer wording for where a claim is. Staff wording ("awaiting internal action") stays inside. */
export function claimStatusForCustomer(status: string): { label: string; tone: "open" | "good" | "bad" } {
  switch (status) {
    case "APPROVED": return { label: "Approved", tone: "good" };
    case "PARTIALLY_RESOLVED": return { label: "Partly settled", tone: "good" };
    case "RESOLVED": return { label: "Settled", tone: "good" };
    case "CLOSED": return { label: "Closed", tone: "good" };
    case "REJECTED": return { label: "Not approved", tone: "bad" };
    case "AWAITING_CUSTOMER": return { label: "Waiting for you", tone: "open" };
    case "OPEN": return { label: "Sent to Willsgrove", tone: "open" };
    default: return { label: "Willsgrove is checking", tone: "open" };
  }
}
