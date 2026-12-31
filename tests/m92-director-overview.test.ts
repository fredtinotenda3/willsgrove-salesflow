import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { AGE_BANDS, MAX_PROBLEMS, ageOrders, changeOf, comparisonSpan, rankProblems, waitingByStep, type ProblemFacts, type WaitingOrder } from "@/lib/director/overview-core";
import { buildTrend } from "@/lib/reporting/order-vs-invoice";
import { salesOverTime } from "@/lib/reporting/sales-over-time";
import { tooltip } from "@/components/charts/echarts/theme";

/** Milestone 92 -- the rules of the Director's page. */
const NOW = new Date("2026-12-31T10:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const waiting = (id: string, step: WaitingOrder["step"], hours: number, value: number | null = 10): WaitingOrder => ({ id, reference: id, customer: `Shop ${id}`, step, since: ago(hours), value });

describe("orders waiting", () => {
  it("puts every wait in one age band, on whole days, and calls it late only past the limit of its step", () => {
    const aged = ageOrders([waiting("a", "RECEIVED", 23.9), waiting("b", "RECEIVED", 24.1), waiting("c", "TO_COMPARE", 47), waiting("d", "DISPATCHED", 71.9), waiting("e", "DISPATCHED", 72), waiting("f", "READY_TO_DISPATCH", 24 * 8)], NOW);
    expect(aged.map((o) => [o.id, o.days, o.band, o.late])).toEqual([["f", 8, "8", true], ["e", 3, "3", true], ["d", 2, "1", true], ["c", 1, "1", false], ["b", 1, "1", true], ["a", 0, "0", false]]);
  });
  it("adds up: bands to the step, steps to the total, and an unknown value is counted apart, not as zero", () => {
    const w = waitingByStep(ageOrders([waiting("a", "RECEIVED", 1), waiting("b", "RECEIVED", 100, null), waiting("c", "DISPATCHED", 300, 5.5)], NOW));
    for (const r of w.rows) expect(r.bands.reduce((s, b) => s + b.count, 0)).toBe(r.count);
    expect([w.rows.length, w.count, w.value, w.unvalued, w.oldestDays]).toEqual([4, 3, 15.5, 1, 12]);
  });
  it("has no gap or overlap between the bands, also for a clock ahead of ours", () => {
    AGE_BANDS.forEach((b, i) => { if (i > 0) expect(b.from).toBe(AGE_BANDS[i - 1]!.to); });
    expect(ageOrders([waiting("x", "RECEIVED", -5)], NOW)[0]).toMatchObject({ days: 0, band: "0", late: false });
  });
});

describe("compared with", () => {
  it("takes the same days, never a longer period", () => {
    expect(comparisonSpan("thu", "2026-12-31", "2026-12-31", NOW)).toMatchObject({ from: "2026-12-24", to: "2026-12-24", running: true });
    expect(comparisonSpan("week", "2026-12-28", "2026-12-31", NOW)).toMatchObject({ from: "2026-12-21", to: "2026-12-24" });
    expect(comparisonSpan("month", "2026-12-01", "2026-12-10", NOW)).toMatchObject({ from: "2026-11-01", to: "2026-11-10", running: false });
    // A whole month against a whole month, and 30 March never becomes 2 March.
    expect(comparisonSpan("month", "2026-12-01", "2026-12-31", NOW)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(comparisonSpan("month", "2026-03-01", "2026-03-30", NOW)).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
  });
  it("gives no percentage against nothing and no verdict on an unfinished day", () => {
    expect(changeOf(5, 0, { up: "good" }).text).toBe("nothing before");
    expect(changeOf(5, 10, { up: "good", unfinished: true })).toEqual({ text: "day not over", tone: "plain" });
    expect(changeOf(5, 10, { up: "good" })).toEqual({ text: "down 50%", tone: "bad" });
    expect(changeOf(-5, -10, { up: "good" })).toEqual({ text: "better", tone: "good" });
    expect(changeOf(91.5, 90, { up: "good", points: true }).text).toBe("up 1.5 points");
  });
});

describe("needs you", () => {
  const none: ProblemFacts = { waiting: [], scope: "this week", trips: { losing: [], unknown: 0, href: "/t" }, lost: { amount: 0, percent: null, products: [], href: "/l" }, cash: { overdue: 0, overdueUsd: 0, oldestHours: null }, claims: { count: 0, valueUsd: 0 }, returnsNotRecorded: 0 };
  it("says nothing when nothing is wrong", () => expect(rankProblems(none)).toEqual([]));
  it("puts the most money first, a problem without a figure last, and never more than five", () => {
    const list = rankProblems({
      ...none,
      waiting: ageOrders([waiting("a", "RECEIVED", 90, 900), waiting("b", "TO_COMPARE", 90, 800), waiting("c", "DISPATCHED", 90, 700)], NOW),
      lost: { amount: 850, percent: 12, products: [{ name: "Apples", lost: 800 }], href: "/l" },
      trips: { losing: [{ route: "R", amount: -20.5 }], unknown: 2, href: "/t" }, claims: { count: 1, valueUsd: 30 }, returnsNotRecorded: 4,
    });
    expect(list.map((p) => p.key)).toEqual(["late:RECEIVED", "lost", "late:TO_COMPARE", "claims", "trips"]);
    expect(list.map((p) => p.amount)).toEqual([900, 850, 800, 30, 20.5]);
    expect(list).toHaveLength(MAX_PROBLEMS);
  });
  it("tells nothing about trip money to a reader who may not see costs", () => {
    expect(rankProblems({ ...none, trips: null, returnsNotRecorded: 1 }).map((p) => [p.key, p.amount])).toEqual([["returns", null]]);
  });
});

describe("what became of the orders", () => {
  const f = { dateFrom: "2026-12-01", dateTo: "2026-12-14", currency: "USD" } as const;
  const orders = [
    { day: "2026-12-01", compared: true, lines: [{ quantity: 10, price: 2, invoiced: 12 }] },
    { day: "2026-12-02", compared: true, lines: [{ quantity: 10, price: 2, invoiced: 23 }] },
    { day: "2026-12-09", compared: false, lines: [{ quantity: 5, price: 2, invoiced: 0 }] },
  ];
  const lost = (period: "day" | "month") => ({ points: [{ bucket: period === "day" ? "2026-12-01" : "2026-12", lost: 6 }], totals: { lost: 6 } }) as never;
  it("always adds up to the ordered value, per bar and in total, also when SAP invoiced more", () => {
    const s = salesOverTime(buildTrend(orders, { ...f, period: "day" }), lost("day"));
    for (const p of [...s.points, s.totals]) expect(p.invoiced + p.lost + p.waiting + p.other).toBeCloseTo(p.ordered, 2);
    expect([s.points[0]!.other, s.points[1]!.other, s.totals.other]).toEqual([2, -3, -1]);
  });
  it("gives the same totals by day and by month", () => {
    const by = (period: "day" | "month") => salesOverTime(buildTrend(orders, { ...f, period }), lost(period)).totals;
    expect(by("month")).toEqual(by("day"));
  });
  it("does not call the gap lost sales when lost sales were not read", () => {
    const s = salesOverTime(buildTrend(orders, { ...f, period: "day" }), null);
    expect([s.splitsLost, s.totals.lost, s.totals.other]).toEqual([false, 8, -3]);
  });
});

it("a customer name cannot put markup in a tooltip", () => {
  expect(tooltip('<img src=x onerror="a">', [{ name: "a&b", value: "1" }])).not.toContain("<img");
});
