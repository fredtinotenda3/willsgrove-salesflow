import { describe, expect, it } from "vitest";
import { canonicalJson, isFullEvaluation, planRecommendationSync, type StoredRecommendation } from "@/lib/reporting/decision-sync-plan";
import type { RecommendationCandidate } from "@/lib/reporting/decision-types";
import type { ReportFilters } from "@/lib/reporting/types";

const cand = (key: string, over: Partial<RecommendationCandidate> = {}): RecommendationCandidate =>
  ({ dedupeKey: key, ruleId: "R", ruleVersion: 1, decisionCategory: "PRODUCT", priority: "HIGH", confidence: "HIGH", title: `t ${key}`, explanation: "e", evidence: { a: 1, b: { x: 2, y: 3 } }, recommendedNextAction: "n", reportingPeriodFrom: "2026-11-15", reportingPeriodTo: "2026-12-14", ...over }) as RecommendationCandidate;
const row = (key: string, over: Partial<StoredRecommendation> = {}): StoredRecommendation => ({
  id: `id-${key}`, dedupeKey: key, status: "OPEN", statusById: null, ruleVersion: 1, decisionCategory: "PRODUCT", priority: "HIGH", confidence: "HIGH", title: `t ${key}`, explanation: "e",
  evidence: { b: { y: 3, x: 2 }, a: 1 }, recommendedNextAction: "n", reportingPeriodFrom: "2026-11-15", reportingPeriodTo: "2026-12-14", currencyCode: null, ...over,
});

describe("recommendation sync plan", () => {
  it("creates new findings and only touches unchanged ones (JSON key order does not matter)", () => {
    const plan = planRecommendationSync([row("a")], [cand("a"), cand("b")], false);
    expect(plan.create.map((c) => c.dedupeKey)).toEqual(["b"]);
    expect(plan.touchIds).toEqual(["id-a"]);
    expect(plan.update).toEqual([]);
  });
  it("updates a finding whose content changed", () => {
    const plan = planRecommendationSync([row("a")], [cand("a", { priority: "MEDIUM" })], false);
    expect(plan.update.map((u) => u.id)).toEqual(["id-a"]);
    expect(plan.touchIds).toEqual([]);
  });
  it("closes active findings that are no longer detected, on the full view only", () => {
    const stored = [row("gone"), row("ack", { status: "ACKNOWLEDGED" }), row("kept")];
    const full = planRecommendationSync(stored, [cand("kept")], true);
    expect(full.autoResolve.map((r) => r.id).sort()).toEqual(["id-ack", "id-gone"]);
    const filtered = planRecommendationSync(stored, [cand("kept")], false);
    expect(filtered.autoResolve).toEqual([]);
  });
  it("never touches a person's resolved or dismissed finding", () => {
    const stored = [row("done", { status: "RESOLVED", statusById: "u1" }), row("no", { status: "DISMISSED", statusById: "u1" })];
    const plan = planRecommendationSync(stored, [cand("done"), cand("no")], true);
    expect(plan.autoResolve).toEqual([]);
    expect(plan.reopen).toEqual([]);
  });
  it("reopens a finding the system closed when it is detected again", () => {
    const plan = planRecommendationSync([row("a", { status: "RESOLVED", statusById: null })], [cand("a")], true);
    expect(plan.reopen).toEqual([{ id: "id-a", fromStatus: "RESOLVED" }]);
  });
  it("keeps one candidate per key", () => {
    expect(planRecommendationSync([], [cand("a"), cand("a", { title: "later" })], false).create).toHaveLength(1);
  });
});

describe("full evaluation detection", () => {
  const base = { dateFrom: null, dateTo: null, customerId: null, productId: null, salespersonId: null, sapItemCode: null, productSearch: null, productCategory: null, lostSalesReason: null, currency: null } as unknown as ReportFilters;
  it("is true for the default view and false once anything narrows it", () => {
    expect(isFullEvaluation(base)).toBe(true);
    expect(isFullEvaluation({ ...base, currency: "USD" })).toBe(true);
    expect(isFullEvaluation({ ...base, dateFrom: "2026-12-01" })).toBe(false);
    expect(isFullEvaluation({ ...base, customerId: "c1" })).toBe(false);
    expect(isFullEvaluation({ ...base, currency: "ZWG" })).toBe(false);
  });
  it("canonicalJson ignores key order", () => {
    expect(canonicalJson({ a: 1, b: [2, { c: 3, d: 4 }] })).toBe(canonicalJson({ b: [2, { d: 4, c: 3 }], a: 1 }));
  });
});

import { readFileSync } from "node:fs";
describe("customers with no purchase history", () => {
  it("are no longer reported one by one", () => {
    const src = readFileSync("lib/reporting/decision-intelligence-queries.ts", "utf8");
    expect(src).toMatch(/if \(hasAnyOrderHistory && daysSinceLastOrder !== null && daysSinceLastOrder >= CUSTOMER_RECENCY_THRESHOLD_DAYS\)/);
    expect(src).not.toMatch(/if \(!hasAnyOrderHistory \|\|/);
  });
});
