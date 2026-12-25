import { describe, it, expect } from "vitest";
import {
  DEFAULT_THRESHOLDS,
  ageingStatus,
  digestText,
  formatHarare,
  formatWait,
  isLineWaiting,
  mayStartRun,
  nextThreshold,
  reminderText,
  thresholdsFromSettings,
} from "@/lib/invoice-ageing/core";
import { SETTING_DEFINITIONS, resolveSettingValues, validateSettingChange } from "@/lib/admin/settings-registry";

const H = 3_600_000;
const t = DEFAULT_THRESHOLDS;

describe("M52 invoice ageing rules", () => {
  it("reaches each level exactly on its threshold, never before", () => {
    expect(ageingStatus(24 * H - 1, t)).toBe("ON_TIME");
    expect(ageingStatus(24 * H, t)).toBe("APPROACHING");
    expect(ageingStatus(48 * H - 1, t)).toBe("APPROACHING");
    expect(ageingStatus(48 * H, t)).toBe("OVERDUE");
    expect(ageingStatus(96 * H, t)).toBe("SIGNIFICANTLY_OVERDUE");
    expect(ageingStatus(400 * H, t)).toBe("SIGNIFICANTLY_OVERDUE");
  });

  it("uses the configured hours, and the agreed defaults (24 / 48 / 96) when nothing is set", () => {
    expect(thresholdsFromSettings({})).toEqual({ approachingHours: 24, overdueHours: 48, significantlyOverdueHours: 96 });
    const custom = thresholdsFromSettings({ "invoicing.ageingApproachingHours": 8, "invoicing.ageingOverdueHours": 24, "invoicing.ageingSignificantlyOverdueHours": 72 });
    expect(ageingStatus(8 * H, custom)).toBe("APPROACHING");
    expect(ageingStatus(72 * H, custom)).toBe("SIGNIFICANTLY_OVERDUE");
  });

  it("gives the next threshold and when it falls, none after the last", () => {
    const start = new Date("2026-12-21T07:00:00Z");
    expect(nextThreshold(start, "ON_TIME", t)).toEqual({ level: "APPROACHING", at: new Date("2026-12-22T07:00:00Z") });
    expect(nextThreshold(start, "OVERDUE", t)).toEqual({ level: "SIGNIFICANTLY_OVERDUE", at: new Date("2026-12-25T07:00:00Z") });
    expect(nextThreshold(start, "SIGNIFICANTLY_OVERDUE", t)).toBeNull();
  });

  it("keeps the clock running only for lines still waiting for an invoice", () => {
    expect(isLineWaiting({ status: "AWAITING_INVOICE", latest: null })).toBe(true);
    expect(isLineWaiting({ status: "UNEXPLAINED", latest: null })).toBe(true);
    expect(isLineWaiting({ status: "REASON_OUTDATED", latest: { reason: "CUSTOMER_CANCELLED" } })).toBe(true);
    // "Still to be invoiced on another invoice" explains the gap but the order is still waiting.
    expect(isLineWaiting({ status: "EXPLAINED", latest: { reason: "AWAITING_FURTHER_INVOICE" } })).toBe(true);
    expect(isLineWaiting({ status: "EXPLAINED", latest: { reason: "CUSTOMER_CANCELLED" } })).toBe(false);
    for (const status of ["FULLY_INVOICED", "OVER_INVOICED", "UNIT_DIFFERS", "NOT_PICKED", "NOTHING_PICKED"] as const) {
      expect(isLineWaiting({ status, latest: null })).toBe(false);
    }
  });

  it("formats waits and Harare times plainly", () => {
    expect(formatWait(20 * 60_000)).toBe("under 1 h");
    expect(formatWait(5 * H + 59 * 60_000)).toBe("5 h");
    expect(formatWait(48 * H)).toBe("2 d");
    expect(formatWait(52 * H)).toBe("2 d 4 h");
    expect(formatHarare(new Date("2026-12-24T07:05:00Z"))).toContain("09:05");
  });

  it("writes a reminder that names the order, customer, PO and what is missing", () => {
    const start = new Date("2026-12-21T07:00:00Z");
    const none = reminderText({ reference: "SO-1", customerName: "TM Gweru", customerPoReference: "221096", waitingLines: 3, totalLines: 3, partiallyInvoiced: false }, "OVERDUE", 50 * H, start);
    expect(none.title).toBe("Overdue: order SO-1 waiting 2 d 2 h for its SAP invoice");
    expect(none.message).toContain("TM Gweru, PO 221096");
    expect(none.message).toContain("no SAP invoice yet");
    const part = reminderText({ reference: "SO-2", customerName: "X", customerPoReference: null, waitingLines: 1, totalLines: 4, partiallyInvoiced: true }, "APPROACHING", 25 * H, start);
    expect(part.message).toContain("1 of 4 lines still not invoiced");
    expect(part.message).not.toContain("PO");
  });

  it("summarises many reminders in one, worst first", () => {
    expect(digestText({ APPROACHING: 2, SIGNIFICANTLY_OVERDUE: 5 })).toEqual({
      title: "7 orders waiting too long for their SAP invoice",
      message: "5 significantly overdue, 2 approaching. Open Invoice ageing for the list.",
    });
  });

  it("never starts a check while one runs; activity waits 15 minutes; a dead run does not block for ever", () => {
    const now = new Date("2026-12-24T10:00:00Z");
    const ago = (m: number) => new Date(now.getTime() - m * 60_000);
    expect(mayStartRun("ACTIVITY", null, now)).toBe(true);
    expect(mayStartRun("CRON", { startedAt: ago(2), finishedAt: null }, now)).toBe(false);
    expect(mayStartRun("MANUAL", { startedAt: ago(2), finishedAt: null }, now)).toBe(false);
    expect(mayStartRun("CRON", { startedAt: ago(11), finishedAt: null }, now)).toBe(true);
    expect(mayStartRun("ACTIVITY", { startedAt: ago(14), finishedAt: ago(13) }, now)).toBe(false);
    expect(mayStartRun("ACTIVITY", { startedAt: ago(15), finishedAt: ago(14) }, now)).toBe(true);
    expect(mayStartRun("MANUAL", { startedAt: ago(1), finishedAt: ago(1) }, now)).toBe(true);
  });

  it("registers the thresholds as validated settings that can never invert", () => {
    const keys = SETTING_DEFINITIONS.filter((d) => d.group === "invoicing").map((d) => d.key);
    expect(keys).toEqual(["invoicing.ageingApproachingHours", "invoicing.ageingOverdueHours", "invoicing.ageingSignificantlyOverdueHours", "invoicing.ageingRemindCapturer"]);
    const current = resolveSettingValues([]);
    expect(current["invoicing.ageingRemindCapturer"]).toBe(0);
    expect(validateSettingChange("invoicing.ageingOverdueHours", 24, current)).toMatchObject({ ok: false });
    expect(validateSettingChange("invoicing.ageingApproachingHours", 60, current)).toMatchObject({ ok: false });
    expect(validateSettingChange("invoicing.ageingSignificantlyOverdueHours", 48, current)).toMatchObject({ ok: false });
    expect(validateSettingChange("invoicing.ageingOverdueHours", 36, current)).toEqual({ ok: true, value: 36 });
  });
});
