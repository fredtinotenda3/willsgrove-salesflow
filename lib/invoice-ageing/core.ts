import type { DifferenceReason, LineStatus } from "@/lib/invoice-differences/core";

/**
 * Milestone 52 -- invoice ageing (pure).
 *
 * The clock starts when picking is authorised (orders picked before M57) or, since M57, when the order is sent to
 * invoicing: from then on the order is waiting for its SAP invoice. It stops once every picked line is invoiced or carries a reason that closes the gap (M51). A reason
 * of "still to be invoiced on another invoice" keeps the clock running, because the order is still waiting.
 * Hours are elapsed hours, nights and weekends included; dates and times are shown in Harare time.
 */

export type AgeingLevel = "APPROACHING" | "OVERDUE" | "SIGNIFICANTLY_OVERDUE";
export type AgeingStatus = "ON_TIME" | AgeingLevel;

export const LEVELS: readonly AgeingLevel[] = ["APPROACHING", "OVERDUE", "SIGNIFICANTLY_OVERDUE"];

export type AgeingThresholds = { approachingHours: number; overdueHours: number; significantlyOverdueHours: number };

export const DEFAULT_THRESHOLDS: AgeingThresholds = { approachingHours: 24, overdueHours: 48, significantlyOverdueHours: 96 };

/** Reads the three invoicing.* settings, falling back to the defaults for any that are missing. */
export function thresholdsFromSettings(values: Record<string, number>): AgeingThresholds {
  return {
    approachingHours: values["invoicing.ageingApproachingHours"] ?? DEFAULT_THRESHOLDS.approachingHours,
    overdueHours: values["invoicing.ageingOverdueHours"] ?? DEFAULT_THRESHOLDS.overdueHours,
    significantlyOverdueHours: values["invoicing.ageingSignificantlyOverdueHours"] ?? DEFAULT_THRESHOLDS.significantlyOverdueHours,
  };
}

export function thresholdHours(level: AgeingLevel, t: AgeingThresholds): number {
  return level === "APPROACHING" ? t.approachingHours : level === "OVERDUE" ? t.overdueHours : t.significantlyOverdueHours;
}

const HOUR_MS = 3_600_000;

/** The highest threshold reached. Exactly on a threshold counts as reached. */
export function ageingStatus(waitedMs: number, t: AgeingThresholds): AgeingStatus {
  if (waitedMs >= t.significantlyOverdueHours * HOUR_MS) return "SIGNIFICANTLY_OVERDUE";
  if (waitedMs >= t.overdueHours * HOUR_MS) return "OVERDUE";
  if (waitedMs >= t.approachingHours * HOUR_MS) return "APPROACHING";
  return "ON_TIME";
}

/** The next threshold this order will cross, and when; null once significantly overdue. */
export function nextThreshold(clockStartedAt: Date, status: AgeingStatus, t: AgeingThresholds): { level: AgeingLevel; at: Date } | null {
  const next: AgeingLevel | null = status === "ON_TIME" ? "APPROACHING" : status === "APPROACHING" ? "OVERDUE" : status === "OVERDUE" ? "SIGNIFICANTLY_OVERDUE" : null;
  if (!next) return null;
  return { level: next, at: new Date(clockStartedAt.getTime() + thresholdHours(next, t) * HOUR_MS) };
}

export const STATUS_LABELS: Record<AgeingStatus, string> = {
  ON_TIME: "Within time",
  APPROACHING: "Approaching",
  OVERDUE: "Overdue",
  SIGNIFICANTLY_OVERDUE: "Significantly overdue",
};

/** Line statuses (M51) that mean the line is still waiting for an invoice. */
const WAITING_STATUSES: ReadonlySet<LineStatus> = new Set<LineStatus>(["AWAITING_INVOICE", "UNEXPLAINED", "REASON_OUTDATED"]);

/**
 * Whether one order line keeps the clock running. Invoiced in full, over-invoiced, in another unit (an invoice
 * arrived; M51 shows the unit problem), nothing picked, or explained by a closing reason: not waiting.
 */
export function isLineWaiting(line: { status: LineStatus; latest: { reason: DifferenceReason } | null }): boolean {
  if (WAITING_STATUSES.has(line.status)) return true;
  return line.status === "EXPLAINED" && line.latest?.reason === "AWAITING_FURTHER_INVOICE";
}

/** "3 d 4 h", "5 h", "under 1 h". */
export function formatWait(ms: number): string {
  if (ms < HOUR_MS) return "under 1 h";
  const hours = Math.floor(ms / HOUR_MS);
  const d = Math.floor(hours / 24);
  const h = hours % 24;
  return d === 0 ? `${h} h` : h === 0 ? `${d} d` : `${d} d ${h} h`;
}

const HARARE = "Africa/Harare";
export function formatHarare(date: Date): string {
  return date.toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: HARARE });
}

/** Above this many new reminders for one person in one check, they get one summary instead of one per order. */
export const DIGEST_LIMIT = 5;

export type ReminderOrder = {
  reference: string;
  customerName: string;
  customerPoReference: string | null;
  waitingLines: number;
  totalLines: number;
  partiallyInvoiced: boolean;
  /** M57: what started the clock. Omitted = picking (orders picked before M57). */
  clockFrom?: "PICKING" | "SENT_TO_INVOICING";
};

export function reminderText(order: ReminderOrder, level: AgeingLevel, waitedMs: number, clockStartedAt: Date): { title: string; message: string } {
  const what = order.partiallyInvoiced ? `${order.waitingLines} of ${order.totalLines} lines still not invoiced` : "no SAP invoice yet";
  const po = order.customerPoReference ? `, PO ${order.customerPoReference}` : "";
  return {
    title: `${STATUS_LABELS[level]}: order ${order.reference} waiting ${formatWait(waitedMs)} for its SAP invoice`,
    message: `${order.customerName}${po}: ${order.clockFrom === "SENT_TO_INVOICING" ? "sent to invoicing" : "picking authorised"} ${formatHarare(clockStartedAt)}, ${what}. Upload the SAP invoice, or record why a line will not be invoiced.`,
  };
}

export function digestText(counts: Partial<Record<AgeingLevel, number>>): { title: string; message: string } {
  const total = LEVELS.reduce((s, l) => s + (counts[l] ?? 0), 0);
  const parts = [...LEVELS].reverse().filter((l) => (counts[l] ?? 0) > 0).map((l) => `${counts[l]} ${STATUS_LABELS[l].toLowerCase()}`);
  return {
    title: `${total} orders waiting too long for their SAP invoice`,
    message: `${parts.join(", ")}. Open Invoice ageing for the list.`,
  };
}

/** Activity-triggered checks run at most this often across the whole app. */
export const ACTIVITY_INTERVAL_MINUTES = 15;
/** A run that has not finished after this long is treated as dead, so it cannot block later checks for ever. */
export const STALE_RUN_MINUTES = 10;

export type RunTrigger = "CRON" | "ACTIVITY" | "MANUAL";

/**
 * Whether a check may start now, given the latest run. Never while another run is in progress (and not stale).
 * Activity-triggered checks also wait ACTIVITY_INTERVAL_MINUTES since the last start; cron and manual checks don't.
 */
export function mayStartRun(trigger: RunTrigger, latest: { startedAt: Date; finishedAt: Date | null } | null, now: Date): boolean {
  if (!latest) return true;
  const sinceStart = now.getTime() - latest.startedAt.getTime();
  const running = latest.finishedAt === null && sinceStart < STALE_RUN_MINUTES * 60_000;
  if (running) return false;
  if (trigger === "ACTIVITY") return sinceStart >= ACTIVITY_INTERVAL_MINUTES * 60_000;
  return true;
}
