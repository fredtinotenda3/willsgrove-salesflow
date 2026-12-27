import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { pageWindow } from "@/lib/pagination-window";
import { getEffectiveOrderStatus, getOrderNextActions } from "@/lib/order-display";
import { DISPATCHED_NOT_DELIVERED, IN_PICKING, LEFT_WAREHOUSE, ORDER_STEP_WHERE, orderViewWhere } from "@/lib/order-stage-where";
import { ORDER_VIEWS, ORDER_TABS, isOrderView } from "@/lib/order-views";
import { parseOrderListQuery, ORDER_DEFAULT_PAGE_SIZE } from "@/lib/order-queries";

describe("order stage views", () => {
  it("shows each step's orders with the condition its card counts", () => {
    expect(ORDER_VIEWS).not.toContain("PICKING");
    for (const step of ["RECEIVED", "TO_COMPARE", "READY_TO_DISPATCH"] as const) expect(orderViewWhere(step)).toBe(ORDER_STEP_WHERE[step]);
    expect(orderViewWhere("ALL")).toEqual({});
    for (const view of ORDER_VIEWS) if (view !== "ALL") expect(JSON.stringify(orderViewWhere(view))).toContain(JSON.stringify({ NOT: LEFT_WAREHOUSE }));
  });

  it("moves a received order to comparison as soon as its invoice is in, without being sent first", () => {
    const base = { status: "RECEIVED", dispatchStatuses: [] };
    expect(getEffectiveOrderStatus(base).label).toBe("Received");
    expect(getEffectiveOrderStatus({ ...base, hasInvoice: true }).label).toBe("Waiting for comparison");
    expect(getOrderNextActions({ ...base, hasInvoice: true }).map((a) => a.key)).toEqual(["COMPARE"]);
  });

  it("Picking page is PICKING status only; Dispatch page is left-warehouse and not fully delivered", () => {
    expect(IN_PICKING).toEqual({ status: "PICKING" });
    expect(DISPATCHED_NOT_DELIVERED.AND).toHaveLength(2);
  });

  it("parses and validates the view parameter", () => {
    const ok = parseOrderListQuery(new URLSearchParams("view=received"));
    expect(ok.ok && ok.query.view).toBe("RECEIVED");
    expect(parseOrderListQuery(new URLSearchParams("view=picking")).ok).toBe(false);
    expect(isOrderView("OPEN")).toBe(true);
    const def = parseOrderListQuery(new URLSearchParams(""));
    expect(def.ok && def.query.pageSize).toBe(ORDER_DEFAULT_PAGE_SIZE);
    expect(ORDER_DEFAULT_PAGE_SIZE).toBe(10);
  });
});

describe("pageWindow", () => {
  it("shows first, last and two either side", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(10, 20)).toEqual([1, "gap", 8, 9, 10, 11, 12, "gap", 20]);
    expect(pageWindow(4, 20)).toEqual([1, 2, 3, 4, 5, 6, "gap", 20]);
  });
});

describe("Orders page tabs", () => {
  it("offer only stages orders pass through, all of which are valid views", () => {
    expect([...ORDER_TABS]).toEqual(["OPEN", "AWAITING_ACCEPTANCE", "RECEIVED", "TO_COMPARE", "READY_TO_DISPATCH", "CANCELLED", "ALL"]);
    for (const tab of ORDER_TABS) expect(ORDER_VIEWS).toContain(tab);
  });
});
