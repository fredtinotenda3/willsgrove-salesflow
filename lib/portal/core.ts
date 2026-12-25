import { createHash, randomBytes } from "node:crypto";

/**
 * Milestone 54 -- customer portal rules (pure).
 */

/** A single-use link token: 32 random bytes, URL-safe. Only its SHA-256 is stored. */
export function newPortalToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashPortalToken(token) };
}

export function hashPortalToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Tokens are 43 URL-safe characters; anything else is refused before the database is asked. */
export function looksLikePortalToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------------------------------------------
// Tracking: what the customer sees about an order. A step is shown as done only when its event exists.

export type TrackingFacts = {
  status: string;
  fromPortal: boolean;
  receivedAt: Date | null;
  acceptedAt: Date | null;
  pickingStartedAt: Date | null;
  pickedAt: Date | null;
  invoicedAt: Date | null;
  dispatchedAt: Date | null;
  deliveredAt: Date | null;
};

export type TrackingStepKey = "SUBMITTED" | "ACCEPTED" | "PICKING" | "AWAITING_INVOICE" | "INVOICED" | "DISPATCHED" | "DELIVERED";

export type Tracking = {
  current: string;
  /** REJECTED / CANCELLED orders stop: the remaining steps are not shown as pending. */
  stopped: "REJECTED" | "CANCELLED" | null;
  steps: { key: TrackingStepKey; label: string; at: Date | null; done: boolean }[];
};

export const TRACKING_LABELS: Record<TrackingStepKey, string> = {
  SUBMITTED: "Submitted",
  ACCEPTED: "Accepted",
  PICKING: "Being picked",
  AWAITING_INVOICE: "Picked, awaiting invoice",
  INVOICED: "Invoiced",
  DISPATCHED: "Dispatched",
  DELIVERED: "Delivered",
};

export function trackingFor(f: TrackingFacts): Tracking {
  const accepted = f.fromPortal ? f.acceptedAt : f.receivedAt;
  const steps: Tracking["steps"] = [
    { key: "SUBMITTED", label: f.fromPortal ? "Submitted" : "Received", at: f.receivedAt, done: f.receivedAt !== null },
    { key: "ACCEPTED", label: "Accepted", at: accepted, done: accepted !== null && f.status !== "AWAITING_ACCEPTANCE" && f.status !== "REJECTED" },
    { key: "PICKING", label: TRACKING_LABELS.PICKING, at: f.pickingStartedAt, done: f.pickingStartedAt !== null },
    { key: "AWAITING_INVOICE", label: TRACKING_LABELS.AWAITING_INVOICE, at: f.pickedAt, done: f.pickedAt !== null },
    { key: "INVOICED", label: TRACKING_LABELS.INVOICED, at: f.invoicedAt, done: f.invoicedAt !== null },
    { key: "DISPATCHED", label: TRACKING_LABELS.DISPATCHED, at: f.dispatchedAt, done: f.dispatchedAt !== null },
    { key: "DELIVERED", label: TRACKING_LABELS.DELIVERED, at: f.deliveredAt, done: f.deliveredAt !== null },
  ];
  // Staff orders have no separate acceptance: it is the same moment as receipt, so the step is not shown twice.
  const shown = f.fromPortal ? steps : steps.filter((s) => s.key !== "ACCEPTED");
  const stopped = f.status === "REJECTED" ? "REJECTED" : f.status === "CANCELLED" ? "CANCELLED" : null;
  if (stopped) return { current: stopped === "REJECTED" ? "Not accepted" : "Cancelled", stopped, steps: shown.filter((s) => s.done) };
  if (f.status === "AWAITING_ACCEPTANCE") return { current: "Submitted — waiting for Willsgrove to accept", stopped: null, steps: shown };
  const last = [...shown].reverse().find((s) => s.done);
  return { current: last ? (last.key === "SUBMITTED" ? "Received" : last.label) : "Received", stopped: null, steps: shown };
}

// ---------------------------------------------------------------------------------------------------------------
// Draft lines: quantities customers type.

export const MAX_DRAFT_LINES = 200;

/**
 * A positive quantity with at most 4 decimals and below 1,000,000; returns the normalised string or null.
 * A comma is refused, never guessed: "1,000" could mean one thousand or one, and a wrong guess ships the wrong amount.
 */
export function parsePortalQuantity(raw: string | number): string | null {
  const s = String(raw).trim();
  if (!/^\d{1,6}(\.\d{1,4})?$/.test(s)) return null;
  const n = Number(s);
  if (!(n > 0)) return null;
  return s.replace(/^0+(?=\d)/, "");
}
