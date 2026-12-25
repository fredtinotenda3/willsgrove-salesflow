import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { noticesFor } from "@/lib/portal/notifications";
import { ORDER_LIKE_CLASSIFICATIONS, unitsAgree } from "@/lib/portal/core";
import { UPLOAD_REASON_TEXT } from "@/lib/portal/upload-text";

/** Milestone 55 -- the portal's pure rules: notices from recorded events, unit spellings, upload wording. */

const at = (h: number) => new Date(Date.UTC(2026, 11, 20, h));
const step = (key: string, h: number | null) => ({ key, at: h === null ? null : at(h), done: h !== null });

describe("notices are worked out from recorded events only", () => {
  it("a portal order: accepted, invoiced, on its way, delivered — each once its event exists", () => {
    const n = noticesFor({ id: "o", status: "READY_TO_INVOICE", fromPortal: true, stopAt: null, steps: [step("SUBMITTED", 8), step("ACCEPTED", 9), step("PICKING", 10), step("INVOICED", 12), step("DISPATCHED", 13), step("DELIVERED", null)] });
    expect(n.map((x) => [x.kind, x.eventAt.getUTCHours()])).toEqual([
      ["ACCEPTED", 9],
      ["INVOICED", 12],
      ["DISPATCHED", 13],
    ]);
  });
  it("a staff-taken order has no acceptance notice", () => {
    expect(noticesFor({ id: "o", status: "RECEIVED", fromPortal: false, stopAt: null, steps: [step("SUBMITTED", 8), step("ACCEPTED", 8)] })).toEqual([]);
  });
  it("a waiting order has nothing to tell yet", () => {
    expect(noticesFor({ id: "o", status: "AWAITING_ACCEPTANCE", fromPortal: true, stopAt: null, steps: [step("SUBMITTED", 8), step("ACCEPTED", null)] })).toEqual([]);
  });
  it("rejection and cancellation need their recorded time; without it nothing is invented", () => {
    expect(noticesFor({ id: "o", status: "REJECTED", fromPortal: true, stopAt: at(10), steps: [step("SUBMITTED", 8)] }).map((x) => x.kind)).toEqual(["REJECTED"]);
    expect(noticesFor({ id: "o", status: "CANCELLED", fromPortal: true, stopAt: at(11), steps: [step("SUBMITTED", 8), step("ACCEPTED", 9)] }).map((x) => x.kind)).toEqual(["ACCEPTED", "CANCELLED"]);
    expect(noticesFor({ id: "o", status: "CANCELLED", fromPortal: false, stopAt: null, steps: [] })).toEqual([]);
  });
  it("a step marked done without a time does not make a notice", () => {
    expect(noticesFor({ id: "o", status: "RECEIVED", fromPortal: true, stopAt: null, steps: [{ key: "DISPATCHED", at: null, done: true }] })).toEqual([]);
  });
});

describe("units written on a PO", () => {
  it("spelling variants of the product's own unit agree", () => {
    for (const [w, u] of [["kgs", "KG"], ["Kilograms", "KG"], ["kg.", "KG"], ["boxes", "BOX"], ["Box", "BOX"], ["trays", "TRAY"], ["Bunches", "BUNCH"], ["nets", "NET"], ["pcs", "EA"], ["each", "EA"], ["Pkt", "PKT"]]) expect(unitsAgree(w, u)).toBe(true);
  });
  it("no unit written means nothing to disagree with", () => {
    expect(unitsAgree(null, "KG")).toBe(true);
    expect(unitsAgree("  ", "BOX")).toBe(true);
  });
  it("a different unit is never treated as the same (no conversion is guessed)", () => {
    for (const [w, u] of [["box", "KG"], ["kg", "BOX"], ["tray", "EA"], ["pocket", "KG"], ["18kg box", "KG"]]) expect(unitsAgree(w, u)).toBe(false);
  });
});

describe("upload reading", () => {
  it("only order-like documents are read into an order", () => {
    expect([...ORDER_LIKE_CLASSIFICATIONS].sort()).toEqual(["CHAT_SCREENSHOT", "CUSTOMER_PO", "HANDWRITTEN_LIST", "ORDER_SHEET"]);
    for (const no of ["PRICE_LIST", "DELIVERY_NOTE", "UNRELATED"]) expect(ORDER_LIKE_CLASSIFICATIONS.has(no)).toBe(false);
  });
  it("every reason a line waits has wording for the customer", () => {
    for (const r of ["NO_MATCH", "UNSURE_MATCH", "QUANTITY", "UNIT", "DUPLICATE"] as const) expect(UPLOAD_REASON_TEXT[r].length).toBeGreaterThan(20);
  });
});
