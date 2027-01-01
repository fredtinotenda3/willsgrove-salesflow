import { describe, expect, it } from "vitest";
import { addDays, dayKeyOf, defaultView, directorWindow, isDirectorView, localDate, mondayOf, paceToTarget, percentChange, resolveWeekStart, startOfLocalDay } from "@/lib/director/period";
import { sheetName } from "@/lib/reporting/workbook";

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

describe("Excel sheet names", () => {
  it("are legal and unique", () => {
    const used = new Set<string>();
    expect(sheetName("A/B: really long section title that goes on", used).length).toBeLessThanOrEqual(31);
    expect(sheetName("Cash", used)).toBe("Cash");
    expect(sheetName("Cash", used)).toBe("Cash 2");
  });
});
