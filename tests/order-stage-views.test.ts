import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { pageWindow } from "@/lib/pagination-window";
import { DISPATCHED_NOT_DELIVERED, IN_PICKING, LEFT_WAREHOUSE, orderViewWhere } from "@/lib/order-stage-where";
import { ORDER_VIEWS, ORDER_TABS, isOrderView } from "@/lib/order-views";
import { parseOrderListQuery, ORDER_DEFAULT_PAGE_SIZE } from "@/lib/order-queries";

describe("order stage views", () => {
  it("keeps picking and dispatched orders off the Orders page", () => {
    expect(ORDER_VIEWS).not.toContain("PICKING");
    for (const view of ORDER_VIEWS) {
      const where = orderViewWhere(view);
      expect(where.AND).toEqual(expect.arrayContaining([{ NOT: LEFT_WAREHOUSE }]));
      expect(JSON.stringify(where)).not.toContain('"PICKING"');
    }
  });

  it("splits Ready to Invoice from Invoiced by a live invoice line matched to the order (M51: line-level)", () => {
    expect(JSON.stringify(orderViewWhere("READY_TO_INVOICE"))).toContain('"NOT":{"matchedSapInvoiceLines":{"some":{"sapInvoice":{"isCancelledOrReversed":false}}}}');
    expect(JSON.stringify(orderViewWhere("INVOICED"))).toContain('{"matchedSapInvoiceLines":{"some":{"sapInvoice":{"isCancelledOrReversed":false}}}}');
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
    expect([...ORDER_TABS]).toEqual(["OPEN", "AWAITING_ACCEPTANCE", "RECEIVED", "READY_TO_INVOICE", "INVOICED", "CANCELLED"]);
    for (const tab of ORDER_TABS) expect(ORDER_VIEWS).toContain(tab);
  });
});
