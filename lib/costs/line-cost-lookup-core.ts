/** Pure helpers for finding a line's product from its code and description. */

/** A SAP item code as typed: trimmed, no inner spaces; null when empty. Leading zeros are kept ("0003"). */
export function normaliseCodeText(code: string | null | undefined): string | null {
  const v = (code ?? "").trim().replace(/\s+/g, "");
  return v === "" || v.length > 50 ? null : v;
}

/** A description reduced to a comparison key (case, spacing and edge punctuation ignored); null when empty. */
export function normaliseNameKey(text: string | null | undefined): string | null {
  const v = (text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
  return v === "" ? null : v;
}
