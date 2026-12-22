/**
 * Milestone 43 -- turn an audit event's before/after JSON into readable rows: one per field, with what it was and what
 * it became. Pure. Fields present only in `after` (a reason, an outcome, an id for context) are shown as notes, not as
 * changes, because nothing was there before to change.
 */
export type AuditDiffRow = { field: string; before: string; after: string; kind: "changed" | "added" | "removed" | "note" };

const NOTE_FIELDS = new Set(["reason", "outcome", "orderId", "reference"]);

export function formatAuditValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Human label for a camelCase field name: "customerPoReference" -> "Customer po reference". */
export function fieldLabel(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function diffAuditEntry(before: unknown, after: unknown): AuditDiffRow[] {
  const b = asRecord(before);
  const a = asRecord(after);
  // Not objects (a bare value or a list): show it whole rather than guess at fields.
  if ((before !== null && before !== undefined && !b) || (after !== null && after !== undefined && !a)) {
    return [{ field: "Value", before: formatAuditValue(before), after: formatAuditValue(after), kind: "changed" }];
  }
  if (!b && !a) return [];
  const keys = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])];
  const rows: AuditDiffRow[] = [];
  for (const k of keys) {
    const inB = b !== null && k in b;
    const inA = a !== null && k in a;
    const bv = inB ? b![k] : undefined;
    const av = inA ? a![k] : undefined;
    if (!inB && NOTE_FIELDS.has(k)) {
      if (av !== null && av !== undefined && av !== "") rows.push({ field: fieldLabel(k), before: "", after: formatAuditValue(av), kind: "note" });
      continue;
    }
    const same = JSON.stringify(bv ?? null) === JSON.stringify(av ?? null);
    if (same) continue;
    rows.push({ field: fieldLabel(k), before: formatAuditValue(bv), after: formatAuditValue(av), kind: !inB ? "added" : !inA ? "removed" : "changed" });
  }
  const order = { changed: 0, added: 1, removed: 2, note: 3 } as const;
  return rows.sort((x, y) => order[x.kind] - order[y.kind]);
}
