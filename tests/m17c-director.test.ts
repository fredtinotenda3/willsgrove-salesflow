import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { addDays, dayKeyOf, defaultView, directorWindow, isDirectorView, localDate, mondayOf, paceToTarget, percentChange, resolveWeekStart, startOfLocalDay } from "@/lib/director/period";
import { buildAttention, buildChanges, formatHours, type AttentionInputs } from "@/lib/director/summary";
import { buildDirectorWorkbook, sheetName } from "@/lib/director/xlsx";
import type { DirectorReport } from "@/lib/director/types";

/** Milestone 17C / 18 -- Director day tabs and weekly summary (pure parts). */

describe("business-local days (Harare, UTC+2)", () => {
  it("a day starts at 22:00 UTC the evening before", () => {
    expect(startOfLocalDay("2026-12-08").toISOString()).toBe("2026-12-07T22:00:00.000Z");
    expect(localDate(new Date("2026-12-07T22:30:00Z"))).toBe("2026-12-08");
    expect(localDate(new Date("2026-12-07T21:59:00Z"))).toBe("2026-12-07");
  });
  it("weeks start on Monday; day keys", () => {
    expect(mondayOf("2026-12-09")).toBe("2026-12-07");
    expect(mondayOf("2026-12-13")).toBe("2026-12-07");
    expect(dayKeyOf("2026-12-08")).toBe("tue");
    expect(dayKeyOf("2026-12-13")).toBe("sun");
    expect(addDays("2026-12-07", 7)).toBe("2026-12-14");
  });
  it("validates views", () => {
    for (const v of ["mon", "tue", "wed", "thu", "fri", "sat", "sun", "week"]) expect(isDirectorView(v)).toBe(true);
    expect(isDirectorView("daily")).toBe(false);
    expect(isDirectorView(undefined)).toBe(false);
  });
});

describe("one window per tab -- a Tuesday tab never contains Monday", () => {
  const now = new Date("2026-12-09T10:00:00Z"); // Wednesday 12:00 Harare
  const week = "2026-12-07";
  it("Tuesday is exactly Tuesday 00:00-24:00 Harare, compared with the previous Tuesday", () => {
    const w = directorWindow("tue", week, now);
    expect(w.current.from.toISOString()).toBe("2026-12-07T22:00:00.000Z");
    expect(w.current.to.toISOString()).toBe("2026-12-08T22:00:00.000Z");
    expect(w.partial).toBe(false);
    expect(w.future).toBe(false);
    expect(w.comparison.from.toISOString()).toBe("2026-11-30T22:00:00.000Z");
    expect(w.comparison.to.getTime() - w.comparison.from.getTime()).toBe(86400000);
  });
  it("Monday's window ends where Tuesday's starts (no overlap)", () => {
    expect(directorWindow("mon", week, now).current.to.toISOString()).toBe(directorWindow("tue", week, now).current.from.toISOString());
  });
  it("today runs to now and compares with the same weekday last week to the same time", () => {
    const w = directorWindow("wed", week, now);
    expect(w.partial).toBe(true);
    expect(w.current.to.toISOString()).toBe(now.toISOString());
    expect(w.comparison.to.getTime() - w.comparison.from.getTime()).toBe(w.current.to.getTime() - w.current.from.getTime());
    expect(w.current.label).toContain("to 12:00");
  });
  it("a later day of this week is marked future", () => {
    expect(directorWindow("fri", week, now).future).toBe(true);
  });
  it("the weekly summary is Monday 00:00 to now, against last week to the same point", () => {
    const w = directorWindow("week", week, now);
    expect(w.current.from.toISOString()).toBe("2026-12-06T22:00:00.000Z");
    expect(w.partial).toBe(true);
    expect(w.current.from.getTime() - w.comparison.from.getTime()).toBe(7 * 86400000);
  });
  it("resolves the week from any date in it, never a future week", () => {
    expect(resolveWeekStart("2026-11-26", now)).toBe("2026-11-23");
    expect(resolveWeekStart("2027-01-20", now)).toBe("2026-12-07");
    expect(resolveWeekStart("garbage", now)).toBe("2026-12-07");
  });
  it("opens today's tab; Sunday opens the weekly summary", () => {
    expect(defaultView(now)).toBe("wed");
    expect(defaultView(new Date("2026-12-13T09:00:00Z"))).toBe("week");
  });
});

describe("pace and change", () => {
  it("no target = no pace", () => expect(paceToTarget(500, 0, 3)).toEqual({ status: "no-target" }));
  it("straight-line pace", () => expect(paceToTarget(300, 700, 3.5)).toEqual({ status: "ok", percentOfTarget: 42.9, straightLineByNow: 350, aheadBy: -50 }));
  it("percent change is undefined from zero", () => {
    expect(percentChange(5, 0)).toBeNull();
    expect(percentChange(15, 10)).toBe(50);
  });
});

describe("needs attention / what changed (scoped to the tab)", () => {
  it("reports only movements and flags the bad direction", () => {
    const items = buildChanges([
      { label: "Deliveries", current: 8, previous: 10, polarity: "up-good" },
      { label: "Claims", current: 1, previous: 3, polarity: "down-good" },
      { label: "Same", current: 4, previous: 4, polarity: "up-good" },
    ], "Tuesday 1 Dec");
    expect(items.map((i) => i.severity)).toEqual(["attention", "info"]);
    expect(items[0].text).toBe("Deliveries: 8 (down from 10 on Tuesday 1 Dec)");
  });
  const base: AttentionInputs = { scope: "on Tuesday", awaitingApproval: 0, awaitingFulfilment: 0, awaitingCustomerDecision: { count: 0, valueUsd: "0.00" }, confirmedLost: { count: 0, valueUsd: "0.00" }, deliveryExceptions: 0, claimsOpened: { count: 0, exposureUsd: "0.00" }, invoicesWithoutTripCost: 0, lossMakingOrders: 0, plannedTrips: [] };
  it("a quiet day needs nothing", () => expect(buildAttention(base)).toEqual([]));
  it("every item names its own day; live items only when passed (today)", () => {
    const d = buildAttention({ ...base, awaitingApproval: 2, deliveryExceptions: 1, plannedTrips: [{ reference: "TRP-1", unpinned: 0, savingKm: 12.5 }, { reference: "TRP-2", unpinned: 2, savingKm: null }] });
    expect(d.every((x) => !x.text.includes("now"))).toBe(true);
    expect(d.find((x) => x.text.startsWith("2 order(s)"))?.text).toContain("on Tuesday");
    expect(d.some((x) => x.text.includes("12.5 km shorter"))).toBe(true);
    expect(d.some((x) => x.text.includes("TRP-2: 2 stop(s)"))).toBe(true);
    const live = buildAttention({ ...base, scope: "today", live: { recommendations: [{ priority: "CRITICAL", title: "Customer X stopped ordering" }], overdueSettlements: 1 } });
    expect(live[0]).toMatchObject({ severity: "critical" });
    expect(live[1].text).toContain("(now)");
  });
  it("formats hours", () => {
    expect(formatHours(5.4)).toBe("5 h");
    expect(formatHours(72)).toBe("3 days");
  });
});

describe("Director Excel export", () => {
  const report: DirectorReport = {
    view: "tue",
    title: "Tuesday report",
    weekStart: "2026-12-07",
    date: "2026-12-08",
    generatedAt: "2026-12-09T10:00:00.000Z",
    currentLabel: "Tuesday 8 Dec 2026",
    priorLabel: "Tuesday 1 Dec 2026",
    partial: false,
    future: false,
    completeness: { subject: "trips that left", total: 2, parts: [{ label: "settled", count: 1, tone: "good" }] },
    headline: [{ label: "Orders received", value: "4", previous: "3", change: 33.3, polarity: "up-good", basis: "b" }],
    attention: [{ severity: "attention", text: "2 order(s) received on Tuesday are still waiting for review or approval." }],
    changes: [{ severity: "info", text: "Orders received: 4 (up from 3 on Tuesday 1 Dec)" }],
    sections: [
      { id: "orders", title: "Orders and the order pipeline", howToRead: "x", charts: [{ kind: "hbars", title: "Pipeline", howToRead: "y", format: "count", series: [{ key: "orders", label: "Orders", color: "#000" }], rows: [{ label: "Approved", values: { orders: 3 } }], emptyText: "none" }] },
      { id: "invoices-trips", title: "Invoices and what it cost to deliver them", howToRead: "z", table: { columns: ["Invoice", "Order"], rows: [["INV-1", "ORD-1"]], emptyText: "none" } },
    ],
    notes: ["Money is in USD."],
  };
  it("writes a summary sheet (headline, attention, changes) and one sheet per section", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildDirectorWorkbook(report)) as unknown as ArrayBuffer);
    expect(wb.worksheets.map((s) => s.name)).toEqual(["Summary", "Orders and the order pipeline", "Invoices and what it cost to d"].map((n) => n.slice(0, 28).trim()));
    const text = (i: number) => JSON.stringify(wb.worksheets[i].getSheetValues());
    expect(text(0)).toContain("Orders received");
    expect(text(0)).toContain("[ATTENTION] 2 order(s)");
    expect(text(1)).toContain("Approved");
    expect(text(2)).toContain("INV-1");
  });
  it("sheet names are legal and unique", () => {
    const used = new Set<string>();
    expect(sheetName("A/B: really long section title that goes on", used).length).toBeLessThanOrEqual(31);
    expect(sheetName("Cash", used)).toBe("Cash");
    expect(sheetName("Cash", used)).toBe("Cash 2");
  });
});
