/** Spacing, case and a written-out label ("order no 268947", "PO 268947") do not change which PO is meant. */
export const normRef = (v: string | null | undefined) =>
  (v ?? "")
    .trim()
    .toUpperCase()
    // The label goes only when something separates it from the number, so "POLAND-1" is left alone.
    .replace(/^(?:PURCHASE\s*ORDER|ORDER|P\.?\s?O\.?)(?:\s*(?:NUMBER|NO\.?))?(?:[\s.:#-]+|(?=\d))(?=\S)/, "")
    .replace(/\s+/g, "");

/**
 * Milestone 82 -- a PO number as a key: the customer's PO on the order is the Reference / Vendor Inv# on the SAP invoice.
 * Null when there is no number in it: "ALLOCATION", "KADOMA" and the like are printed on many invoices and name no order.
 * It is unique per customer, not across customers: each shop numbers its own POs.
 */
export function poKey(v: string | null | undefined): string | null {
  const key = normRef(v);
  return /\d/.test(key) ? key : null;
}

export const samePo = (a: string | null | undefined, b: string | null | undefined): boolean => {
  const key = poKey(a);
  return key !== null && key === poKey(b);
};

/** The longest run of digits in a key, to narrow a database search before comparing keys exactly. */
export const poDigits = (key: string): string => (key.match(/\d+/g) ?? [""]).reduce((a, b) => (b.length > a.length ? b : a));
