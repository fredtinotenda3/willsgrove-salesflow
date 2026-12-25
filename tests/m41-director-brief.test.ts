import { describe, it, expect } from "vitest";
import { buildBrief, buildCompleteness, buildLadder, buildMoney, buildNeedsYou, change, rankNeedsYou, type NeedsYouInput, type NeedsYouRow } from "@/lib/director/brief";

/**
 * Milestone 41 -- the Director briefing builders (pure). The rules under test are the page's non-negotiables:
 * ordered / approved / delivered / invoiced stay separate, "collected" is never zero, a missing value is never zero,
 * pending is not a loss, cost figures are absent without permission, and a template with nothing to say is left out.
 */

const emptyNeeds: NeedsYouInput = {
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

const ladderIn = {
  scope: "on Monday 21 Dec",
  ordered: { valueUsd: "1000", orders: 4, unpricedLines: 0, otherCurrencyOrders: 0 },
  approved: { valueUsd: "800", orders: 3, unpricedLines: 2, otherCurrencyOrders: 1 },
  delivered: { valueUsd: "600.5", deliveries: 2, unpricedLines: 0 },
  invoiced: { valueUsd: "550", invoices: 2, otherCurrencyInvoices: 0, notAdded: 0 },
};

describe("money ladder", () => {
  it("keeps five separate steps and never shows collected as zero", () => {
    const steps = buildLadder(ladderIn);
    expect(steps.map((s) => s.key)).toEqual(["ordered", "approved", "delivered", "invoiced", "collected"]);
    expect(steps.map((s) => s.value)).toEqual(["1000.00", "800.00", "600.50", "550.00", null]);
    const collected = steps[4];
    expect(collected.basis).toBe("UNAVAILABLE");
    expect(collected.note).toMatch(/not zero/i);
    expect(steps[0].note).toMatch(/not revenue/i);
  });

  it("marks a step Estimated when lines have no price and names what is left out", () => {
    const steps = buildLadder(ladderIn);
    expect(steps[0].basis).toBe("ACTUAL");
    expect(steps[1].basis).toBe("ESTIMATED");
    expect(steps[1].note).toContain("2 line(s) without a price");
    expect(steps[1].note).toContain("1 order(s) in other currencies");
    expect(buildLadder({ ...ladderIn, delivered: { ...ladderIn.delivered, unpricedLines: 1 } })[2].basis).toBe("ESTIMATED");
  });
});

describe("needs you", () => {
  const row = (p: Partial<NeedsYouRow>): NeedsYouRow => ({ kind: "recommendation", severity: "watch", title: "t", record: "", ageDays: null, impactUsd: null, impactBasis: "UNAVAILABLE", action: "a", href: "/", ...p });

  it("ranks urgent first, then money at risk, then age, stably", () => {
    const ranked = rankNeedsYou([
      row({ title: "watch-big", impactUsd: "900" }),
      row({ title: "urgent-small", severity: "urgent", impactUsd: "10" }),
      row({ title: "info", severity: "info", impactUsd: "5000" }),
      row({ title: "urgent-big", severity: "urgent", impactUsd: "500" }),
      row({ title: "watch-none-old", ageDays: 9 }),
      row({ title: "watch-none-new", ageDays: 1 }),
    ]);
    expect(ranked.map((r) => r.title)).toEqual(["urgent-big", "urgent-small", "watch-big", "watch-none-old", "watch-none-new", "info"]);
  });

  it("is empty when nothing is waiting", () => {
    expect(buildNeedsYou(emptyNeeds)).toEqual([]);
  });

  it("builds approval, cash, claims, backlog and decision rows with honest bases", () => {
    const rows = buildNeedsYou({
      ...emptyNeeds,
      awaitingApproval: [
        { id: "o1", reference: "ORD-1", customer: "TM", valueUsd: "250.00", ageDays: 0 },
        { id: "o2", reference: "ORD-2", customer: "OK", valueUsd: null, ageDays: 3 },
      ],
      unsettled: [{ tripId: "t1", reference: "TRP-1", issuedUsd: "120.00", otherCurrencies: ["ZWG 300"], ageHours: 50, overdue: true }],
      openClaims: { count: 2, exposureUsd: "75", oldestDays: 4 },
      invoicingBacklog: { count: 3, oldestDays: 2, first: { id: "o9", reference: "ORD-9", customer: "Spar" } },
      customerDecisions: { count: 1, oldestDays: 1 },
    });
    const byKind = Object.fromEntries(rows.map((r) => [r.kind + (r.record.includes("ORD-2") ? "-2" : ""), r]));
    expect(byKind["order-approval"].severity).toBe("watch"); // 0 days old
    expect(byKind["order-approval"].impactBasis).toBe("ESTIMATED");
    expect(byKind["order-approval-2"].severity).toBe("urgent");
    expect(byKind["order-approval-2"].impactBasis).toBe("MISSING");
    expect(byKind["unsettled-cash"].impactBasis).toBe("PROVISIONAL"); // a cash advance is not an expense
    expect(byKind["unsettled-cash"].record).toContain("ZWG 300"); // never added to USD
    expect(byKind["unsettled-cash"].impactUsd).toBe("120.00");
    expect(byKind["open-claims"].impactBasis).toBe("PENDING"); // a pending claim is not a loss
    expect(byKind["invoicing-backlog"].severity).toBe("urgent");
    expect(byKind["invoicing-backlog"].href).toBe("/orders/o9");
    expect(rows[0].severity).toBe("urgent");
  });

  it("leaves out missing costs when the viewer may not see costs (null)", () => {
    expect(buildNeedsYou({ ...emptyNeeds, missingCosts: null }).some((r) => r.kind === "missing-costs")).toBe(false);
    expect(buildNeedsYou({ ...emptyNeeds, missingCosts: { lines: 3, trips: 1 } }).some((r) => r.kind === "missing-costs")).toBe(true);
  });
});

describe("completeness", () => {
  const base = { trips: { total: 4, complete: 3, partial: 1, notComputed: 0, provisional: 0 }, missingCostLines: 2, invoicesWithoutTripCost: 0, unpricedPickingLines: 0, unpricedOrderLines: 0, canSeeCosts: true };

  it("computes the share of fully costed trips and lists gaps as tasks", () => {
    const c = buildCompleteness(base);
    expect(c.percent).toBe(75);
    expect(c.tasks).toHaveLength(1);
    expect(c.tasks[0].href).toBe("/prices?tab=buying");
  });

  it("hides the cost task without permission and has no percent without trips", () => {
    expect(buildCompleteness({ ...base, canSeeCosts: false }).tasks).toHaveLength(0);
    const none = buildCompleteness({ ...base, trips: { total: 0, complete: 0, partial: 0, notComputed: 0, provisional: 0 }, missingCostLines: 0 });
    expect(none.percent).toBeNull();
    expect(none.summary).toMatch(/No trip/);
  });
});

describe("change()", () => {
  it("states direction and the comparison value, and handles empty comparisons", () => {
    expect(change(110, 100)).toBe(" (up 10% from 100)");
    expect(change(90, 100)).toBe(" (down 10% from 100)");
    expect(change(5, 5)).toBe(" (unchanged)");
    expect(change(5, 0)).toBe(" (none in the comparison period)");
    expect(change(0, 0)).toBe(" (same as the comparison period)");
    expect(change(5, null)).toBe("");
  });
});

describe("the two-minute brief", () => {
  const completeness = buildCompleteness({ trips: { total: 0, complete: 0, partial: 0, notComputed: 0, provisional: 0 }, missingCostLines: 0, invoicesWithoutTripCost: 0, unpricedPickingLines: 0, unpricedOrderLines: 0, canSeeCosts: true });
  const input = {
    scope: "on Monday",
    priorLabel: "last Monday",
    invoiced: { current: 1200, previous: 1000 },
    ordersReceived: { current: 5, previous: 5 },
    shortage: { unavailableUsd: 0, availabilityRate: 100, confirmedLostUsd: 0, awaitingUsd: 0 },
    rejections: { deliveries: 0, rejectedUsd: 0 },
    contribution: { completeTrips: 0, amountUsd: 0, provisional: 0, partialTrips: 0 },
    needsYou: [] as NeedsYouRow[],
    completeness,
  };

  it("leaves out templates with nothing to report and never says 'profit'", () => {
    const s = buildBrief(input);
    expect(s.map((x) => x.text)).toEqual([
      "Invoiced USD 1,200.00 on Monday (up 20% from USD 1,000.00); compared with last Monday.",
      "5 order(s) received (unchanged).",
      "Nothing needs your decision right now.",
    ]);
    expect(s.every((x) => !/profit/i.test(x.text))).toBe(true);
  });

  it("adds shortage, contribution and the first item when there are facts behind them", () => {
    const needs = buildNeedsYou({ ...emptyNeeds, awaitingApproval: [{ id: "o1", reference: "ORD-1", customer: "TM", valueUsd: "250.00", ageDays: 2 }] });
    const s = buildBrief({ ...input, shortage: { unavailableUsd: 40, availabilityRate: 92.5, confirmedLostUsd: 10, awaitingUsd: 30 }, contribution: { completeTrips: 2, amountUsd: 300, provisional: 1, partialTrips: 1 }, needsYou: needs });
    const text = s.map((x) => x.text).join(" | ");
    expect(text).toContain("USD 40.00 requested could not be supplied");
    expect(text).toContain("Contribution on 2 fully costed trip(s): USD 300.00 (1 provisional, not settled); 1 partial trip(s) are left out.");
    expect(text).toContain("1 item(s) need you, 1 urgent. First: order waiting for approval (ORD-1 · TM).");
    expect(s.find((x) => x.text.startsWith("Contribution"))?.href).toBe("#b-trips");
  });

  it("has no contribution sentence without cost permission", () => {
    expect(buildBrief({ ...input, contribution: null }).some((x) => x.text.startsWith("Contribution"))).toBe(false);
  });
});

describe("money panel", () => {
  const m = {
    scope: "on Monday",
    invoiced: { usd: "550", count: 2, otherCurrency: 1, notAdded: 0 },
    contribution: { completeTrips: 0, amount: "0", provisional: 0, partialTrips: 2, partialAmount: "40", notComputed: 1, trips: 3 },
    lost: { confirmedUsd: "10", confirmedCount: 1, awaitingUsd: "30", awaitingCount: 2 },
    claims: { raisedUsd: "5", raisedCount: 1, openNowUsd: "75", openNowCount: 2, otherCurrencies: ["ZWG 100.00"] },
    returnsAtDeliveryUsd: "12",
    creditNotes: { usd: "0", count: 0, otherCurrency: 0 },
    unsettledCashUsd: "120.00",
    unsettledTrips: 1,
  };

  it("shows a contribution that cannot be computed as Missing, not zero, and calls it Contribution", () => {
    const f = buildMoney(m);
    const c = f.find((x) => x.key === "contribution")!;
    expect(c.value).toBeNull();
    expect(c.basis).toBe("MISSING");
    expect(c.label).toMatch(/^Contribution/);
    expect(f.every((x) => !/profit/i.test(x.label))).toBe(true);
  });

  it("drops the contribution figure entirely without permission", () => {
    expect(buildMoney({ ...m, contribution: null }).some((x) => x.key === "contribution")).toBe(false);
  });

  it("labels pending, provisional and other currencies honestly", () => {
    const f = Object.fromEntries(buildMoney(m).map((x) => [x.key, x]));
    expect(f["claims"].basis).toBe("PENDING");
    expect(f["claims"].note).toContain("not a confirmed loss");
    expect(f["claims"].note).toContain("ZWG 100.00");
    expect(f["lost-awaiting"].basis).toBe("PENDING");
    expect(f["unsettled-cash"].basis).toBe("PROVISIONAL");
    expect(f["unsettled-cash"].note).toContain("not an expense");
    expect(f["invoiced"].note).toContain("1 invoice(s) in other currencies are not added");
    expect(f["invoiced"].note).toContain("excluding VAT");
  });

  it("M53: says how many USD invoices were not added, and why, without adding them", () => {
    const f = Object.fromEntries(buildMoney({ ...m, invoiced: { ...m.invoiced, notAdded: 3 } }).map((x) => [x.key, x]));
    expect(f["invoiced"].value).toBe("550.00");
    expect(f["invoiced"].note).toContain("3 USD invoice(s) are not added: typed in SalesFlow, or a SAP import whose figures do not show the VAT");
    expect(f["invoiced"].href).toBe("/reports/invoiced-revenue");
    const ladder = buildLadder({ ...ladderIn, invoiced: { ...ladderIn.invoiced, notAdded: 2 } });
    expect(ladder[3]!.note).toContain("2 not added (typed in SalesFlow, or VAT treatment not confirmed)");
    expect(ladder[3]!.note).toContain("excluding VAT");
  });

  it("marks a computed contribution Provisional while any trip is unsettled", () => {
    const c = buildMoney({ ...m, contribution: { ...m.contribution, completeTrips: 2, amount: "300", provisional: 1 } }).find((x) => x.key === "contribution")!;
    expect(c.value).toBe("300.00");
    expect(c.basis).toBe("PROVISIONAL");
    expect(c.note).toContain("Overheads are not deducted");
  });
});
