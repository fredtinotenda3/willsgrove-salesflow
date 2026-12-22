/**
 * Milestone 43 -- the honest states a screen can be in. Each says what happened and why, and points at the fix; none is
 * dressed up as data. Pure, so the wording is tested and shared.
 */
export type StateKind = "empty" | "not-configured" | "missing" | "partial" | "unavailable" | "processing" | "error" | "awaiting";

export const STATE_META: Record<StateKind, { label: string; tone: "neutral" | "amber" | "red" | "blue" }> = {
  empty: { label: "No activity", tone: "neutral" },
  "not-configured": { label: "Not set up", tone: "amber" },
  missing: { label: "Data missing", tone: "red" },
  partial: { label: "Partial data", tone: "amber" },
  unavailable: { label: "Not tracked", tone: "neutral" },
  processing: { label: "Processing", tone: "blue" },
  error: { label: "Could not load", tone: "red" },
  awaiting: { label: "Awaiting action", tone: "blue" },
};
