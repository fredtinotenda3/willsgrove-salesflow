import type { RecommendationCandidate } from "@/lib/reporting/decision-types";
import type { ReportFilters } from "@/lib/reporting/types";

/**
 * Pure planning for the recommendation sync: given what is stored and what was
 * just evaluated, decide what to create, update, touch, reopen and close.
 * No database access, so the rules can be tested.
 */

export type StoredRecommendation = {
  id: string;
  dedupeKey: string;
  status: "OPEN" | "ACKNOWLEDGED" | "IN_PROGRESS" | "RESOLVED" | "DISMISSED";
  statusById: string | null;
  ruleVersion: number;
  decisionCategory: string;
  priority: string;
  confidence: string;
  title: string;
  explanation: string;
  evidence: unknown;
  recommendedNextAction: string;
  reportingPeriodFrom: string;
  reportingPeriodTo: string;
  currencyCode: string | null;
};

export type SyncPlan = {
  create: RecommendationCandidate[];
  /** Stored rows whose evaluated content changed. */
  update: { id: string; candidate: RecommendationCandidate }[];
  /** Stored rows that are unchanged: only their last-evaluated time is refreshed (one statement). */
  touchIds: string[];
  /** Rows the system closed earlier that are detected again. */
  reopen: { id: string; fromStatus: StoredRecommendation["status"] }[];
  /** Active rows no longer detected on the current data (default view only). */
  autoResolve: { id: string; fromStatus: StoredRecommendation["status"] }[];
};

/** JSON with object keys sorted: Postgres stores JSON with its own key order, so two equal values can print differently. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const ACTIVE = new Set(["OPEN", "ACKNOWLEDGED", "IN_PROGRESS"]);

function sameContent(row: StoredRecommendation, c: RecommendationCandidate): boolean {
  return (
    row.ruleVersion === c.ruleVersion &&
    row.decisionCategory === c.decisionCategory &&
    row.priority === c.priority &&
    row.confidence === c.confidence &&
    row.title === c.title &&
    row.explanation === c.explanation &&
    row.recommendedNextAction === c.recommendedNextAction &&
    row.reportingPeriodFrom === c.reportingPeriodFrom &&
    row.reportingPeriodTo === c.reportingPeriodTo &&
    (row.currencyCode ?? null) === (c.currencyCode ?? null) &&
    canonicalJson(row.evidence) === canonicalJson(c.evidence)
  );
}

/**
 * `autoResolve` must only be true when the evaluation saw the WHOLE picture
 * (the default view). A filtered or narrowed evaluation produces fewer
 * candidates, and treating the missing ones as "gone" would close real findings.
 */
export function planRecommendationSync(stored: readonly StoredRecommendation[], candidates: readonly RecommendationCandidate[], autoResolve: boolean): SyncPlan {
  const byKey = new Map<string, RecommendationCandidate>();
  for (const c of candidates) byKey.set(c.dedupeKey, c);
  const storedByKey = new Map(stored.map((r) => [r.dedupeKey, r]));
  const plan: SyncPlan = { create: [], update: [], touchIds: [], reopen: [], autoResolve: [] };

  for (const [key, candidate] of byKey) {
    const row = storedByKey.get(key);
    if (!row) {
      plan.create.push(candidate);
      continue;
    }
    // Closed by the system (no person recorded) and detected again: reopen. A person's own resolve/dismiss is never undone.
    if (row.status === "RESOLVED" && row.statusById === null) plan.reopen.push({ id: row.id, fromStatus: row.status });
    if (sameContent(row, candidate)) plan.touchIds.push(row.id);
    else plan.update.push({ id: row.id, candidate });
  }

  if (autoResolve) {
    for (const row of stored) {
      if (ACTIVE.has(row.status) && !byKey.has(row.dedupeKey)) plan.autoResolve.push({ id: row.id, fromStatus: row.status });
    }
  }
  return plan;
}

/** True only for the unfiltered default view, the one evaluation that sees everything. */
export function isFullEvaluation(f: ReportFilters): boolean {
  return (
    f.dateFrom === null &&
    f.dateTo === null &&
    f.customerId === null &&
    f.productId === null &&
    f.salespersonId === null &&
    f.sapItemCode === null &&
    f.productSearch === null &&
    f.productCategory === null &&
    f.lostSalesReason === null &&
    (f.currency === null || f.currency === "USD")
  );
}
