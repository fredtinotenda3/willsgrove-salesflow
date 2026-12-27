import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { producePicture } from "@/lib/insights/produce";
import { progressSteps, trackingFor } from "@/lib/portal/core";
import { groupNoticesByDay, type PortalNotice } from "@/lib/portal/notifications";

/** Milestone 66 -- pictures, the customer's progress bar and notifications by day. */
describe("product pictures", () => {
  const cases: [string, string][] = [
    ["Butternut 2Kg Pac", "butternut"], ["Pumpkin Grey Per Kg", "pumpkin"], ["Gem Squash Per Kg", "cucumber"], ["Butternut Squash", "butternut"],
    ["Paw Paw Kg", "pawpaw"], ["Litches Kg", "litchi"], ["Okra 250G", "okra"], ["Fine Beans 250G Pnt", "green-beans"], ["Beetroot Per Kg", "beetroot"],
    ["Fresh - Chef'S Mix 400G Satchet", "salad"], ["Fresh & Crunchy 400G Satchet", "salad"], ["Stir Fry 400G", "pan"], ["Strawberry Yoghurt 150g", "milk"],
    ["Strawberries 250G", "strawberry"], ["Grapefruit Per Kg", "orange"], ["Peanut Butter 400g", "nuts"], ["Pears Per Kg", "pear"], ["Coriander", "herb"], ["Fresh Cream 250ml", "milk"],
  ];
  it.each(cases)("%s", (name, picture) => {
    expect(producePicture(name)).toBe(`/produce/${picture}.webp`);
    expect(existsSync(`public/produce/${picture}.webp`)).toBe(true);
  });
});

describe("progress a customer sees", () => {
  const at = new Date("2026-12-20T08:00:00Z");
  const none = { fromPortal: true, receivedAt: at, acceptedAt: null, pickingStartedAt: null, pickedAt: null, invoicedAt: null, dispatchedAt: null, deliveredAt: null };
  it("counts a step before one that happened as passed, and leaves the picking steps out", () => {
    const steps = progressSteps(trackingFor({ ...none, status: "RECEIVED", acceptedAt: at, dispatchedAt: at }));
    expect(steps.map((s) => [s.key, s.done])).toEqual([["SUBMITTED", true], ["ACCEPTED", true], ["INVOICED", true], ["DISPATCHED", true], ["DELIVERED", false]]);
  });
  it("a waiting order has only been received", () => {
    expect(progressSteps(trackingFor({ ...none, status: "AWAITING_ACCEPTANCE" })).filter((s) => s.done).map((s) => s.key)).toEqual(["SUBMITTED"]);
  });
});

describe("notifications by day", () => {
  const notice = (id: string, eventAt: string): PortalNotice => ({ id, orderId: "o", reference: "ORD-1", kind: "ACCEPTED", title: "", tone: "good", eventAt, read: false, poReference: null, lines: 1, products: [] });
  it("uses Harare days", () => {
    // 22:30 UTC on the 26th is 00:30 on the 27th in Harare.
    const days = groupNoticesByDay([notice("a", "2026-12-26T22:30:00Z"), notice("b", "2026-12-26T10:00:00Z"), notice("c", "2026-12-20T10:00:00Z")], "2026-12-27");
    expect(days.map((d) => [d.day, d.label, d.notices.map((n) => n.id)])).toEqual([["2026-12-27", "Today", ["a"]], ["2026-12-26", "Yesterday", ["b"]], ["2026-12-20", null, ["c"]]]);
  });
});
