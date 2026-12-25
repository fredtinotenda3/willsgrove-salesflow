import { describe, it, expect } from "vitest";
import { addMonths, directorWindow, monthLabel, monthStartOf, resolveDirectorPeriod, resolveMonthStart, isDirectorView } from "@/lib/director/period";
import { periodTabs } from "@/lib/director/period-tabs";
import { buildLadder, buildMoney, buildNeedsYou, type NeedsYouInput } from "@/lib/director/brief";
import { METHODOLOGY } from "@/lib/director/analysis";
import { diffAuditEntry, fieldLabel } from "@/lib/ui/audit-diff";
import { toTrackerSteps, currentStage } from "@/lib/ui/stage-tracker";
import { canConfirm } from "@/lib/ui/confirm";
import { STATE_META } from "@/lib/ui/states";

/**
 * Milestone 43 (redesign Stage 1): Month period, honest approval rung, approval requests and overdue deliveries in
 * Needs you, cost dates on Contribution, and the shared primitives' pure logic.
 */

// Monday 21 Dec 2026, 14:00 Harare (12:00 UTC)
const NOW = new Date("2026-12-21T12:00:00Z");

describe("month period", () => {
  it("is a Director view", () => {
    expect(isDirectorView("month")).toBe(true);
  });

  it("month helpers wrap years and clamp to the current month", () => {
    expect(monthStartOf("2026-12-21")).toBe("2026-12-01");
    expect(addMonths("2026-12-01", 1)).toBe("2027-01-01");
    expect(addMonths("2026-01-01", -1)).toBe("2025-12-01");
    expect(monthLabel("2026-02-01")).toBe("February 2026");
    expect(resolveMonthStart("2027-03-04", NOW)).toBe("2026-12-01"); // future clamps
    expect(resolveMonthStart("2026-10-17", NOW)).toBe("2026-10-01");
    expect(resolveMonthStart("nonsense", NOW)).toBe("2026-12-01");
  });

  it("the current month runs from the 1st (Harare midnight) to now, compared with last month to the same point", () => {
    const w = directorWindow("month", "2026-12-01", NOW);
    expect(w.partial).toBe(true);
    expect(w.current.from.toISOString()).toBe("2026-11-30T22:00:00.000Z");
    expect(w.current.to.toISOString()).toBe(NOW.toISOString());
    expect(w.comparison.from.toISOString()).toBe("2026-10-31T22:00:00.000Z");
    // 20 days 14 hours into November
    expect(w.comparison.to.toISOString()).toBe("2026-11-21T12:00:00.000Z");
    expect(w.current.label).toMatch(/^December 2026, to/);
    expect(w.comparison.label).toBe("November 2026, to the same point");
  });

  it("a past month is whole and compared with the whole previous month", () => {
    const w = directorWindow("month", "2026-11-01", NOW);
    expect(w.partial).toBe(false);
    expect(w.current.to.toISOString()).toBe("2026-11-30T22:00:00.000Z");
    expect(w.comparison.from.toISOString()).toBe("2026-09-30T22:00:00.000Z");
    expect(w.comparison.to.toISOString()).toBe("2026-10-31T22:00:00.000Z");
  });

  it("the comparison never runs past the end of a shorter previous month", () => {
    // 31 March 2027, 23:00 Harare: February has only 28 days.
    const w = directorWindow("month", "2027-03-01", new Date("2027-03-31T21:00:00Z"));
    expect(w.comparison.to.toISOString()).toBe(w.current.from.toISOString());
  });

  it("resolves the URL date for each view", () => {
    expect(resolveDirectorPeriod("month", "2026-12-09", NOW)).toEqual({ anchor: "2026-12-01", weekStart: "2026-12-21" });
    expect(resolveDirectorPeriod("month", "2026-11-09", NOW)).toEqual({ anchor: "2026-11-01", weekStart: "2026-11-30" });
    expect(resolveDirectorPeriod("week", "2026-12-17", NOW)).toEqual({ anchor: "2026-12-14", weekStart: "2026-12-14" });
  });

  it("the Day / Week / Month switch keeps the period being looked at", () => {
    const fromDay = periodTabs("wed", "2026-12-16", NOW);
    expect(fromDay.map((t) => [t.key, t.href, t.active])).toEqual([
      ["day", "/reports/director/wed?week=2026-12-14", true],
      ["week", "/reports/director/week?week=2026-12-14", false],
      ["month", "/reports/director/month?week=2026-12-16", false],
    ]);
    const fromPastMonth = periodTabs("month", "2026-11-01", NOW);
    expect(fromPastMonth[0].href).toBe("/reports/director/mon?week=2026-11-30"); // 30 Nov 2026 is a Monday
    expect(fromPastMonth[1].href).toBe("/reports/director/week?week=2026-11-30");
    expect(fromPastMonth[2].active).toBe(true);
  });
});

const ladderIn = {
  scope: "today",
  ordered: { valueUsd: "100", orders: 1, unpricedLines: 0, otherCurrencyOrders: 0 },
  approved: { valueUsd: "0", orders: 0, unpricedLines: 0, otherCurrencyOrders: 0 },
  delivered: { valueUsd: "80", deliveries: 1, unpricedLines: 0 },
  invoiced: { valueUsd: "90", invoices: 1, otherCurrencyInvoices: 0, notAdded: 0 },
};

describe("approval honesty", () => {
  it("shows the Approved rung as Unavailable, not zero, when SalesFlow records no approval", () => {
    const a = buildLadder({ ...ladderIn, approvalRecorded: false })[1];
    expect(a.key).toBe("approved");
    expect(a.value).toBeNull();
    expect(a.basis).toBe("UNAVAILABLE");
    expect(a.note).toMatch(/does not record order approval/);
    expect(a.href).toBeNull();
  });

  it("keeps the measured rung when approvals exist", () => {
    expect(buildLadder({ ...ladderIn, approvalRecorded: true })[1].value).toBe("0.00");
    expect(buildLadder(ladderIn)[1].value).toBe("0.00"); // default unchanged
  });

  it("methodology says approval is not recorded", () => {
    expect(METHODOLOGY.find((m) => m.term === "Approved")!.meaning).toMatch(/no order-approval step/);
  });
});

const base: NeedsYouInput = {
  awaitingApproval: [],
  invoicingBacklog: { count: 0, oldestDays: null, first: null },
  unsettled: [],
  openClaims: { count: 0, exposureUsd: "0", oldestDays: null },
  customerDecisions: { count: 0, oldestDays: null },
  slipping: { count: 0, ageDays: 14, oldest: null },
  missingCosts: null,
  recommendations: [],
  approvalUrgentDays: 1,
};

describe("Needs you: approval requests and overdue deliveries", () => {
  it("lists pending approval requests with a decide link; value is pending, not won or lost", () => {
    const rows = buildNeedsYou({ ...base, approvalRequests: [{ id: "a1", module: "QUOTATIONS", record: "QT-1 · Store", valueUsd: "500.00", ageDays: 2 }, { id: "a2", module: "TRIPS", record: "TRP-1", valueUsd: null, ageDays: 0 }] });
    const q = rows.find((r) => r.href === "/approvals/a1")!;
    expect(q.kind).toBe("approval-request");
    expect(q.severity).toBe("urgent");
    expect(q.title).toBe("Quotation price exception waiting for a decision");
    expect(q.impactBasis).toBe("PENDING");
    const t = rows.find((r) => r.href === "/approvals/a2")!;
    expect(t.severity).toBe("watch");
    expect(t.impactBasis).toBe("UNAVAILABLE");
  });

  it("shows at most five overdue orders individually and summarises the rest", () => {
    const overdueRows = Array.from({ length: 7 }, (_, i) => ({ id: `o${i}`, reference: `ORD-${i}`, customer: "C", due: "2026-12-18", daysLate: i === 0 ? 1 : 3, valueUsd: i === 6 ? null : String(100 - i) }));
    const rows = buildNeedsYou({ ...base, overdue: { total: 9, rows: overdueRows } });
    const individual = rows.filter((r) => r.kind === "overdue-delivery" && r.href.startsWith("/orders/"));
    expect(individual).toHaveLength(5);
    expect(individual.find((r) => r.href === "/orders/o0")!.severity).toBe("watch"); // 1 day late
    expect(individual.find((r) => r.href === "/orders/o1")!.severity).toBe("urgent");
    expect(individual[0].impactBasis).toBe("ESTIMATED");
    const more = rows.find((r) => r.href === "/orders" && r.kind === "overdue-delivery")!;
    expect(more.title).toBe("4 more overdue deliveries");
  });
});

describe("Money: cost dates on Contribution", () => {
  const m = {
    scope: "today",
    invoiced: { usd: "0", count: 0, otherCurrency: 0, notAdded: 0 },
    lost: { confirmedUsd: "0", confirmedCount: 0, awaitingUsd: "0", awaitingCount: 0 },
    claims: { raisedUsd: "0", raisedCount: 0, openNowUsd: "0", openNowCount: 0, otherCurrencies: [] },
    returnsAtDeliveryUsd: "0",
    creditNotes: { usd: "0", count: 0, otherCurrency: 0 },
    unsettledCashUsd: "0",
    unsettledTrips: 0,
  };
  it("names the date range the buying costs were read as of", () => {
    const c = buildMoney({ ...m, contribution: { completeTrips: 2, amount: "100", provisional: 0, partialTrips: 0, partialAmount: "0", notComputed: 0, trips: 2, costDates: { oldest: "2026-12-14", newest: "2026-12-18" } } }).find((x) => x.key === "contribution")!;
    expect(c.note).toContain("Buying costs as of 2026-12-14 to 2026-12-18.");
    const same = buildMoney({ ...m, contribution: { completeTrips: 1, amount: "100", provisional: 0, partialTrips: 0, partialAmount: "0", notComputed: 0, trips: 1, costDates: { oldest: "2026-12-14", newest: "2026-12-14" } } }).find((x) => x.key === "contribution")!;
    expect(same.note).toContain("Buying costs as of 2026-12-14.");
  });
});

describe("audit diff", () => {
  it("lists changed, added and removed fields, and shows reasons as notes", () => {
    const rows = diffAuditEntry({ customer: "TM - Mutare", deliveryAddress: "1 Main St", internalNotes: "x" }, { customer: "TM - Sakubva Mutare", deliveryAddress: "1 Main St", customerPoReference: "308863", reason: "wrong branch" });
    expect(rows).toEqual([
      { field: "Customer", before: "TM - Mutare", after: "TM - Sakubva Mutare", kind: "changed" },
      { field: "Customer po reference", before: "—", after: "308863", kind: "added" },
      { field: "Internal notes", before: "x", after: "—", kind: "removed" },
      { field: "Reason", before: "", after: "wrong branch", kind: "note" },
    ]);
  });

  it("handles empty and non-object entries", () => {
    expect(diffAuditEntry(null, null)).toEqual([]);
    expect(diffAuditEntry(null, { status: "CANCELLED" })).toEqual([{ field: "Status", before: "—", after: "CANCELLED", kind: "added" }]);
    expect(diffAuditEntry(["a"], ["b"])).toEqual([{ field: "Value", before: '["a"]', after: '["b"]', kind: "changed" }]);
    expect(fieldLabel("requestedDeliveryDate")).toBe("Requested delivery date");
  });
});

describe("stage tracker, confirmation and states", () => {
  const stages = [{ key: "r", label: "Received" }, { key: "p", label: "Picking" }, { key: "d", label: "Delivered" }];
  it("marks steps done, current, upcoming, or blocked", () => {
    expect(toTrackerSteps(stages, 1).map((s) => s.state)).toEqual(["done", "current", "upcoming"]);
    expect(toTrackerSteps(stages, 2).map((s) => s.state)).toEqual(["done", "done", "done"]);
    expect(toTrackerSteps(stages, 1, true).map((s) => s.state)).toEqual(["done", "blocked", "upcoming"]);
    expect(currentStage(toTrackerSteps(stages, 1, true))!.key).toBe("p");
    expect(currentStage(toTrackerSteps(stages, 2))).toBeNull();
    expect(toTrackerSteps(stages, 9).every((s) => s.state === "done")).toBe(true); // clamped
  });

  it("a risky action needs the typed text and a reason, and cannot be confirmed twice while running", () => {
    expect(canConfirm({ typed: "", reason: "", pending: false }, { requireText: "ORD-1" }).ok).toBe(false);
    expect(canConfirm({ typed: "ORD-1", reason: "", pending: false }, { requireText: "ORD-1", requireReason: true }).why).toBe("Give a reason of at least 10 characters.");
    expect(canConfirm({ typed: "ORD-1", reason: "customer moved branch", pending: false }, { requireText: "ORD-1", requireReason: true }).ok).toBe(true);
    expect(canConfirm({ typed: "ORD-1", reason: "customer moved branch", pending: true }, { requireText: "ORD-1", requireReason: true }).ok).toBe(false);
  });

  it("every honest state has a label", () => {
    expect(Object.keys(STATE_META).sort()).toEqual(["awaiting", "empty", "error", "missing", "not-configured", "partial", "processing", "unavailable"]);
  });
});
