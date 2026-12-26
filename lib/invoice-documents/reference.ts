/** Spacing, case and a written-out label ("order no 268947", "PO 268947") do not change which PO is meant. */
export const normRef = (v: string | null | undefined) =>
  (v ?? "")
    .trim()
    .toUpperCase()
    // The label goes only when something separates it from the number, so "POLAND-1" is left alone.
    .replace(/^(?:PURCHASE\s*ORDER|ORDER|P\.?\s?O\.?)(?:\s*(?:NUMBER|NO\.?))?(?:[\s.:#-]+|(?=\d))(?=\S)/, "")
    .replace(/\s+/g, "");
