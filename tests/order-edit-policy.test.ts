import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

describe("order edit policy", async () => {
  const { computeOrderEditPolicy, lineModeFor } = await import("@/lib/order-editing");
  const base = { completed: false, liveDispatchCount: 0, invoiced: false, pickingSessionStatus: null, pickedLineIds: [] as string[] };

  it("allows everything before picking", () => {
    const p = computeOrderEditPolicy({ ...base, status: "RECEIVED" });
    expect(p).toMatchObject({ editable: true, canEditHeader: true, canChangeCustomer: true, canAddLines: true, lineMode: "full" });
  });

  it("locks only picked lines to price/notes while picking is in progress", () => {
    const p = computeOrderEditPolicy({ ...base, status: "PICKING", pickingSessionStatus: "IN_PROGRESS", pickedLineIds: ["a"] });
    expect(p.canChangeCustomer).toBe(false);
    expect(p.canAddLines).toBe(true);
    expect(lineModeFor(p, "a")).toBe("priceAndNotes");
    expect(lineModeFor(p, "b")).toBe("full");
  });

  it("after picking: prices and notes only, no new lines", () => {
    const p = computeOrderEditPolicy({ ...base, status: "READY_TO_INVOICE", pickingSessionStatus: "AUTHORIZED" });
    expect(p).toMatchObject({ editable: true, canAddLines: false, lineMode: "priceAndNotes", canEditHeader: true });
  });

  it.each([
    [{ status: "READY_TO_INVOICE", liveDispatchCount: 1 }, /dispatched/],
    [{ status: "READY_TO_INVOICE", invoiced: true }, /invoice/],
    [{ status: "CANCELLED" }, /cancelled/],
  ])("is read-only once %o", (facts, reason) => {
    const p = computeOrderEditPolicy({ ...base, ...facts });
    expect(p.editable).toBe(false);
    expect(p.lineMode).toBe("none");
    expect(p.lockedReason).toMatch(reason);
  });
});
