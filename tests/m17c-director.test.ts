import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { addDays, directorPeriods, isDirectorView, localDate, mondayOf, paceToTarget, percentChange, startOfLocalDay } from "@/lib/director/period";
import { buildChanges, buildDecisions, formatHours, type DecisionInputs } from "@/lib/director/summary";
import { buildDirectorWorkbook, sheetName } from "@/lib/director/xlsx";
import type { DirectorReport } from "@/lib/director/types";

describe("business-local windows (Harare, UTC+2)", () => {
  it("a day starts at 22:00 UTC the evening before", () => {
    expect(startOfLocalDay("2026-12-02").toISOString()).toBe("2026-12-01T22:00:00.000Z");
    expect(localDate(new Date("2026-12-01T22:30:00Z"))).toBe("2026-12-02");
    expect(localDate(new Date("2026-12-01T21:59:00Z"))).toBe("2026-12-01");
  });
  it("weeks start on Monday", () => {
    expect(mondayOf("2026-12-02")).toBe("2026-11-30");
    expect(mondayOf("2026-12-06")).toBe("2026-11-30");
    expect(addDays("2026-11-30", 7)).toBe("2026-12-07");
  });
  it("daily: today so far against yesterday to the same time", () => {
    const now = new Date("2026-12-02T12:00:00Z"); // 14:00 Harare
    const p = directorPeriods("daily", now);
    expect(p.current.from.toISOString()).toBe("2026-12-01T22:00:00.000Z");
    expect(p.current.to.toISOString()).toBe(now.toISOString());
    expect(p.prior.from.toISOString()).toBe("2026-11-30T22:00:00.000Z");
    expect(p.prior.to.toISOString()).toBe("2026-12-01T12:00:00.000Z");
    expect(p.partial).toBe(true);
    expect(p.current.label).toContain("to 14:00");
  });
  it("daily for a past day is the whole day; a future anchor is clamped to today", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    const past = directorPeriods("daily", now, "2026-11-20");
    expect(past.partial).toBe(false);
    expect(past.current.to.getTime() - past.current.from.getTime()).toBe(86400000);
    expect(directorPeriods("daily", now, "2027-01-01").anchorDate).toBe("2026-12-02");
    expect(directorPeriods("daily", now, "2026-02-30").anchorDate).toBe("2026-12-02");
  });
  it("Monday view: last complete week against the week before", () => {
    const p = directorPeriods("week-start", new Date("2026-11-30T06:00:00Z"));
    expect(p.current.from.toISOString()).toBe("2026-11-22T22:00:00.000Z");
    expect(p.current.to.toISOString()).toBe("2026-11-29T22:00:00.000Z");
    expect(p.prior.to.toISOString()).toBe(p.current.from.toISOString());
    expect(p.daysElapsed).toBe(7);
  });
  it("Wednesday view: week to now against last week to the same point", () => {
    const now = new Date("2026-12-02T08:00:00Z");
    const p = directorPeriods("mid-week", now);
    const span = p.current.to.getTime() - p.current.from.getTime();
    expect(p.prior.to.getTime() - p.prior.from.getTime()).toBe(span);
    expect(p.current.from.getTime() - p.prior.from.getTime()).toBe(7 * 86400000);
    expect(p.daysElapsed).toBeCloseTo(span / 86400000, 6);
  });
  it("validates view names", () => {
    expect(isDirectorView("daily")).toBe(true);
    expect(isDirectorView("monthly")).toBe(false);
    expect(isDirectorView(undefined)).toBe(false);
  });
});

describe("pace and change", () => {
  it("no target = no pace (never an invented one)", () => {
    expect(paceToTarget(500, 0, 3)).toEqual({ status: "no-target" });
  });
  it("straight-line pace", () => {
    expect(paceToTarget(300, 700, 3.5)).toEqual({ status: "ok", percentOfTarget: 42.9, straightLineByNow: 350, aheadBy: -50 });
  });
  it("percent change is undefined from zero", () => {
    expect(percentChange(5, 0)).toBeNull();
    expect(percentChange(15, 10)).toBe(50);
  });
});

describe("what changed / what needs a decision", () => {
  it("reports only movements, flags the bad direction", () => {
    const items = buildChanges([
      { label: "Deliveries", current: 8, previous: 10, polarity: "up-good" },
      { label: "Claims opened", current: 1, previous: 3, polarity: "down-good" },
      { label: "Orders received", current: 4, previous: 4, polarity: "up-good" },
      { label: "Unknown before", current: 4, previous: null, polarity: "up-good" },
    ], "yesterday");
    expect(items.map((i) => i.severity)).toEqual(["attention", "info"]);
    expect(items[0].text).toBe("Deliveries: 8 (down from 10, yesterday)");
  });
  const base: DecisionInputs = {
    recommendations: [],
    pendingApprovals: { count: 0, oldestHours: null },
    overdueAdvances: { count: 0, totalUsd: null },
    awaitingCustomerDecision: { count: 0, valueUsd: "0.00", unpriced: 0 },
    invoicingBacklog: { count: 0, oldestDays: null },
    deliveryExceptions: 0,
    lossMakingOrders: 0,
    pace: [],
    plannedTripsWithUnpinnedStops: 0,
    slippingOrders: { count: 0, ageDays: 14 },
  };
  it("nothing open = nothing to decide", () => {
    expect(buildDecisions(base)).toEqual([]);
  });
  it("lists M15 critical/high first and every open position with its count", () => {
    const d = buildDecisions({ ...base, recommendations: [{ id: "r1", priority: "CRITICAL", title: "Customer X stopped ordering" }], overdueAdvances: { count: 2, totalUsd: "300.00" }, pendingApprovals: { count: 1, oldestHours: 50 }, pace: [{ label: "Deliveries", percentOfTarget: 30, aheadBy: -5, unit: "deliveries" }, { label: "Delivered sales", percentOfTarget: 90, aheadBy: 10, unit: "USD" }] });
    expect(d[0]).toMatchObject({ severity: "critical", text: "Customer X stopped ordering" });
    expect(d.some((x) => x.text.includes("2 trip(s)") && x.text.includes("USD 300.00"))).toBe(true);
    expect(d.some((x) => x.text.includes("oldest 2 days"))).toBe(true);
    expect(d.filter((x) => x.text.includes("weekly target")).length).toBe(1);
  });
  it("formats hours", () => {
    expect(formatHours(5.4)).toBe("5 h");
    expect(formatHours(72)).toBe("3 days");
  });
});

describe("Director Excel export", () => {
  const report: DirectorReport = {
    view: "daily",
    title: "Daily view",
    generatedAt: "2026-12-02T12:00:00.000Z",
    currentLabel: "Wed 2 Dec 2026, to 14:00",
    priorLabel: "Tue 1 Dec 2026, to 14:00",
    partial: true,
    anchorDate: "2026-12-02",
    completeness: { subject: "trips in the period", total: 2, parts: [{ label: "settled", count: 1, tone: "good" }, { label: "provisional", count: 1, tone: "warn" }] },
    changes: [{ severity: "info", text: "Deliveries: 8 (up from 6, yesterday)" }],
    decisions: [{ severity: "high", text: "1 trip(s) have cash advances past the settlement deadline." }],
    sections: [
      { id: "flow", title: "Order flow", howToRead: "x", kpis: [{ label: "Orders received", value: "4", previous: "3", change: 33.3, polarity: "up-good", basis: "b" }], chart: { title: "Flow", howToRead: "y", currentLabel: "today", previousLabel: "yesterday", bars: [{ label: "Received", current: 4, previous: 3 }] } },
      { id: "backlog", title: "Invoicing backlog (now)", howToRead: "z", table: { columns: ["Order", "Customer", "Waiting"], rows: [["ORD-1", "Shop", "3"]], emptyText: "none" } },
    ],
    notes: ["Money is in USD."],
  };
  it("writes a summary sheet and one sheet per section with every figure", async () => {
    const buffer = await buildDirectorWorkbook(report);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    expect(wb.worksheets.map((s) => s.name)).toEqual(["Summary", "Order flow", "Invoicing backlog (now)"]);
    const text = (name: string) => JSON.stringify(wb.getWorksheet(name)!.getSheetValues());
    expect(text("Summary")).toContain("[HIGH] 1 trip(s)");
    expect(text("Order flow")).toContain("Orders received");
    expect(text("Invoicing backlog (now)")).toContain("ORD-1");
  });
  it("sheet names are legal and unique", () => {
    const used = new Set<string>();
    expect(sheetName("A/B: really long section title that goes on", used).length).toBeLessThanOrEqual(31);
    expect(sheetName("Cash", used)).toBe("Cash");
    expect(sheetName("Cash", used)).toBe("Cash 2");
  });
});
