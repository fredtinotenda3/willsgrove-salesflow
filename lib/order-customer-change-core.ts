/**
 * Milestone 48 (redesign Stage 4) -- changing an order's customer, the pure rules. Client-safe and unit-tested;
 * lib/order-customer-change.ts applies them on the database inside one transaction.
 *
 * Decisions (agreed with the business, December 2026):
 *   1. Who: SALES_MANAGER and ADMINISTRATOR on any order; a SALESPERSON only on an order they captured.
 *   2. Prices: kept by default. "Re-price" takes each line's price from the new customer (their own override, then
 *      their assigned price list, as at order entry); a line the new customer has no price for keeps its price.
 *   3. Currency: a customer whose currency differs from the order's is refused -- USD and ZWG are never mixed.
 *      Cancel the order and enter it again for that customer instead.
 *   4. PO intake learns the correction automatically: the PO header text this order was read from now means the
 *      new customer.
 *   5. The warehouse assembly form is not tracked: the preview and the result say to re-print it.
 *   6. No parent account: each branch is its own customer.
 *
 * When: only before picking starts (the same edit policy as everything else on the order) and never once the
 * order has been handed to SAP or has an SAP submission in progress or done.
 */

export const MIN_REASON_LENGTH = 10;
export const MAX_REASON_LENGTH = 500;

export type ChangeRole = "SALESPERSON" | "SALES_MANAGER" | "ADMINISTRATOR" | string;

/** Who may change the customer on this order (decision 1). */
export function mayChangeCustomer(role: ChangeRole, actorId: string, capturedById: string, sentToInvoicing: boolean): boolean {
  if (role === "SALES_MANAGER" || role === "ADMINISTRATOR") return true;
  // M79: the invoicing team may already be working from its forms.
  if (sentToInvoicing) return false;
  return role === "SALESPERSON" && actorId === capturedById;
}

export type SapState = { handedToSapAt: string | null; integrationStatus: string | null };

/** An SAP sales order exists or may exist: anything but no attempt, or a failed attempt, locks the customer. */
export function sapLocksCustomer(s: SapState): boolean {
  if (s.handedToSapAt) return true;
  return s.integrationStatus !== null && s.integrationStatus !== "FAILED";
}

export type CurrencyCheck = { ok: true; note: string | null } | { ok: false; message: string };

/** Decision 3: same currency, or a customer with no currency on record (the order keeps its own, said plainly). */
export function checkCurrency(orderCurrency: string, targetCurrency: string | null): CurrencyCheck {
  if (targetCurrency === null) return { ok: true, note: `The new customer has no currency or price list on record; the order stays in ${orderCurrency}.` };
  if (targetCurrency === orderCurrency) return { ok: true, note: null };
  return {
    ok: false,
    message: `The new customer is billed in ${targetCurrency} but this order is in ${orderCurrency}. Currencies are never mixed: cancel this order and enter it again for that customer.`,
  };
}

export function validateReason(raw: string | null | undefined): { ok: true; reason: string } | { ok: false; message: string } {
  const reason = (raw ?? "").trim();
  if (reason.length < MIN_REASON_LENGTH) return { ok: false, message: `Say why the customer is changing (at least ${MIN_REASON_LENGTH} characters).` };
  if (reason.length > MAX_REASON_LENGTH) return { ok: false, message: `Keep the reason under ${MAX_REASON_LENGTH} characters.` };
  return { ok: true, reason };
}

export type LineForDiff = { id: string; lineNumber: number; description: string; productId: string | null; currentPrice: string | null };
export type LinePriceDiff = LineForDiff & {
  /** The new customer's price for this product today, or null when they have none. */
  newPrice: string | null;
  /** same | different | no-new-price (kept either way) | no-product (cannot be priced from a list). */
  kind: "same" | "different" | "no-new-price" | "no-product";
};

const num = (v: string | null) => (v === null ? null : Number(v));

export function diffLinePrices(lines: LineForDiff[], newPriceByProductId: ReadonlyMap<string, string>): LinePriceDiff[] {
  return lines.map((l) => {
    if (!l.productId) return { ...l, newPrice: null, kind: "no-product" };
    const newPrice = newPriceByProductId.get(l.productId) ?? null;
    if (newPrice === null) return { ...l, newPrice: null, kind: "no-new-price" };
    return { ...l, newPrice, kind: num(newPrice) === num(l.currentPrice) ? "same" : "different" };
  });
}

/** The price each line ends with. Keep (default) changes nothing; re-price changes only lines with a different new price. */
export function finalLinePrices(diffs: LinePriceDiff[], reprice: boolean): { id: string; from: string | null; to: string | null }[] {
  return diffs.filter((d) => reprice && d.kind === "different").map((d) => ({ id: d.id, from: d.currentPrice, to: d.newPrice }));
}

export type LocationLike = { label: string; addressLine1: string; addressLine2: string | null; city: string | null; province: string | null };

/** The delivery address written to the order when a location is chosen. */
export function addressFromLocation(l: LocationLike): string {
  return [l.addressLine1, l.addressLine2, l.city, l.province].filter((p): p is string => Boolean(p && p.trim())).join(", ").slice(0, 500);
}

/** Every warning the preview shows besides the price table. */
export function previewWarnings(input: {
  currencyNote: string | null;
  creditHold: boolean;
  termsChange: { from: string | null; to: string | null } | null;
  linkedQuotation: string | null;
  pendingApprovals: number;
  aliasText: string | null;
  sentToInvoicing: boolean;
  linesWithoutNewPrice: number;
  targetHasLocations: boolean;
}): string[] {
  const w: string[] = [];
  if (input.currencyNote) w.push(input.currencyNote);
  if (input.creditHold) w.push("The new customer is on credit hold.");
  if (input.termsChange) w.push(`Payment terms change from ${input.termsChange.from ?? "none"} to ${input.termsChange.to ?? "none"}.`);
  if (input.linkedQuotation) w.push(`This order came from quotation ${input.linkedQuotation}, which stays with the old customer.`);
  if (input.pendingApprovals > 0) w.push(`${input.pendingApprovals} approval request${input.pendingApprovals === 1 ? " is" : "s are"} still pending on this order.`);
  if (input.linesWithoutNewPrice > 0) w.push(`${input.linesWithoutNewPrice} line${input.linesWithoutNewPrice === 1 ? " has" : "s have"} no price for the new customer and will keep the current price.`);
  if (!input.targetHasLocations) w.push("The new customer has no delivery location on record: type the delivery address.");
  if (input.aliasText) w.push(`PO intake will learn that "${input.aliasText}" means the new customer.`);
  w.push(input.sentToInvoicing ? "This order was already sent to invoicing: tell the invoicing team, and reprint its forms after saving." : "Re-print the warehouse assembly form after saving.");
  return w;
}
