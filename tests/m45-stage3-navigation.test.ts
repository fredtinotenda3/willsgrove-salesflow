import { describe, expect, it } from "vitest";
import { NAV_SECTIONS, OTHER_PAGES, activeHref, navLocation, visibleItems } from "@/lib/ui/navigation";
import { capped, emptyResult, normaliseTerm, PER_KIND, totalHits, MAX_TERM } from "@/lib/search/terms";
import { formatStageAge, orderRowNextStep, orderStageAge, type OrderRowInput } from "@/lib/order-row-guide";

const MANAGERS = ["SALES_MANAGER", "ADMINISTRATOR"];
// Every link the sidebar had before Milestone 45, with its role filter (null = every role).
const BEFORE: Record<string, string[] | null> = {
  "/": null, "/orders": null, "/orders/new": null, "/orders/intake": null, "/communications/inbox": null, "/quotations": null,
  "/approvals": null, "/customers": null, "/products": null, "/stock": null, "/fulfilment": null, "/deliveries": null,
  "/trips": null, "/deliveries/history": null, "/invoice-claims": null, "/invoice-reconciliation": null,
  // Milestone 52 adds one link, deliberately: Invoice ageing, visible to every role like reconciliation.
  "/invoice-reconciliation/ageing": null,
  // Milestone 57 adds two, deliberately: Invoicing & comparison and Ready to dispatch, visible to every role.
  "/invoicing": null, "/dispatch-list": null,
  // Milestone 59 adds one, deliberately: Order vs invoice, visible to every role (costs are gated on the page).
  "/insights": null,
  // Milestone 71 adds one, deliberately: Forecast and advice, managers only like the management reports.
  "/reports/outlook": MANAGERS,
  "/returns-credits": null, "/lost-sales": null, "/communications": null,
  "/reports/director": MANAGERS, "/reports/profitability": MANAGERS, "/routes-costs": MANAGERS, "/trips/planner": MANAGERS,
  "/catalogue/health": null, "/tax-codes/import": MANAGERS, "/item-master/import": MANAGERS, "/prices": null, "/price-lists": null,
  "/price-lists/import": null, "/price-lists/customers": null, "/customers/master-import": MANAGERS,
  "/integrations/sap": MANAGERS, "/admin": ["ADMINISTRATOR"],
};

describe("M45 navigation model", () => {
  const items = NAV_SECTIONS.flatMap((s) => s.items);

  const others = OTHER_PAGES.flatMap((s) => s.items);

  it("follows an order from start to finish", () => {
    expect(NAV_SECTIONS.map((s) => s.title)).toEqual(["Overview", "1. Receive", "2. Invoice and compare", "3. Deliver", "4. After delivery", "Results", "Set up"]);
  });

  it("M67: repeats no page, and every page taken off the menu is on Other pages with its role filter", () => {
    const all = [...items, ...others].map((i) => i.href);
    expect(new Set(all).size).toBe(all.length);
    // Pricing pages in the tab bar, and /fulfilment, a redirect to the comparison queue.
    const elsewhere = ["/price-lists/customers", "/price-lists/import", "/fulfilment"];
    // M97: the Reports list is gone, because every report is on the menu; Trips and delivery and Message health came from it.
    const added = ["/more", "/invoice-reconciliation/uploads", "/reports/fulfilment", "/reports/communications"];
    expect(new Set([...all.filter((h) => !added.includes(h)), ...elsewhere])).toEqual(new Set(Object.keys(BEFORE)));
    for (const i of [...items, ...others]) if (!added.includes(i.href)) expect(i.roles ? [...i.roles].sort() : null, i.href).toEqual(BEFORE[i.href] ? [...BEFORE[i.href]!].sort() : null);
    expect(items.some((i) => /pick/i.test(i.name))).toBe(false);
  });

  it("M97: holds each of the six reports once, and hides the two with costs or advice from salespeople", () => {
    const results = NAV_SECTIONS.find((s) => s.title === "Results")!;
    expect(results.items.map((i) => i.href)).toEqual(["/insights", "/reports/profitability", "/lost-sales", "/reports/fulfilment", "/reports/outlook"]);
    expect(visibleItems(results, "SALESPERSON").map((i) => i.href)).toEqual(["/insights", "/lost-sales", "/reports/fulfilment"]);
    expect(activeHref("/reports/profitability")).toBe("/reports/profitability");
    expect(activeHref("/reports/director/waiting")).toBe("/reports/director");
  });

  it("hides restricted links by role and while the role is unknown", () => {
    const today = NAV_SECTIONS[0]!;
    expect(visibleItems(today, "SALESPERSON").map((i) => i.href)).toEqual(["/"]);
    expect(visibleItems(today, "SALES_MANAGER").map((i) => i.href)).toContain("/reports/director");
    expect(visibleItems(today, null).map((i) => i.href)).not.toContain("/reports/director");
    const admin = NAV_SECTIONS.find((s) => s.title === "Set up")!;
    expect(visibleItems(admin, "SALES_MANAGER").map((i) => i.href)).not.toContain("/admin");
  });

  it("highlights only the most specific link", () => {
    expect(activeHref("/trips/planner")).toBe("/more");
    expect(activeHref("/invoice-reconciliation/ageing")).toBe("/more");
    expect(activeHref("/invoice-reconciliation/uploads/abc")).toBe("/invoice-reconciliation/uploads");
    expect(activeHref("/trips/abc")).toBe("/trips");
    expect(activeHref("/deliveries/history")).toBe("/deliveries/history");
    expect(activeHref("/orders/new")).toBe("/orders/new");
    expect(activeHref("/orders/123")).toBe("/orders");
    expect(activeHref("/")).toBe("/");
    expect(activeHref("/search")).toBeNull();
    expect(navLocation("/price-lists/customers")?.section.title).toBe("Other pages");
    expect(navLocation("/prices")?.section.title).toBe("Set up");
  });

  it("calls /deliveries/history the delivered-orders archive", () => {
    expect(items.find((i) => i.href === "/deliveries/history")?.name).toBe("Delivered orders");
    expect(items.some((i) => i.href === "/delivered-orders")).toBe(false);
  });
});

describe("M45 search terms", () => {
  it("normalises and refuses too-short terms", () => {
    expect(normaliseTerm("  ord   123 ")).toBe("ord 123");
    expect(normaliseTerm("a")).toBeNull();
    expect(normaliseTerm(" ")).toBeNull();
    expect(normaliseTerm(null)).toBeNull();
    expect(normaliseTerm("x".repeat(200))!.length).toBe(MAX_TERM);
  });
  it("reports more-than-shown with the extra row", () => {
    const rows = Array.from({ length: PER_KIND + 1 }, (_, i) => i);
    expect(capped(rows)).toEqual({ rows: rows.slice(0, PER_KIND), truncated: true });
    expect(capped(rows.slice(0, PER_KIND)).truncated).toBe(false);
    expect(totalHits(emptyResult("ab"))).toBe(0);
  });
});

describe("M45 orders list row guide", () => {
  const now = new Date("2026-12-22T10:00:00Z");
  const base: OrderRowInput = { id: "o1", status: "RECEIVED", dispatchStatuses: [], invoiceState: "NONE", completed: false, createdAt: "2026-12-20T10:00:00Z", statusSince: null, onRoadSince: [] };

  it("measures age from the entry into the current stage", () => {
    expect(orderStageAge(base, now)?.text).toBe("2d");
    expect(orderStageAge({ ...base, statusSince: "2026-12-22T07:30:00Z" }, now)?.text).toBe("2h");
    expect(orderStageAge({ ...base, status: "PICKING", statusSince: "2026-12-22T09:30:00Z" }, now)?.text).toBe("under 1h");
  });

  it("says nothing rather than guess when the stage start is not recorded", () => {
    expect(orderStageAge({ ...base, status: "PICKING" }, now)).toBeNull();
    expect(orderStageAge({ ...base, status: "READY_TO_INVOICE", invoiceState: "FULL", statusSince: "2026-12-21T10:00:00Z" }, now)).toBeNull();
    expect(orderStageAge({ ...base, status: "READY_TO_INVOICE", dispatchStatuses: ["DELIVERED"], statusSince: "2026-12-21T10:00:00Z" }, now)).toBeNull();
    expect(orderStageAge({ ...base, status: "CANCELLED", statusSince: "2026-12-21T10:00:00Z" }, now)).toBeNull();
  });

  it("times a dispatched order from its latest departure", () => {
    const r = orderStageAge({ ...base, status: "READY_TO_INVOICE", invoiceState: "FULL", dispatchStatuses: ["DEPARTED"], onRoadSince: ["2026-12-21T10:00:00Z", "2026-12-22T04:00:00Z", null] }, now);
    expect(r?.since).toBe("2026-12-22T04:00:00Z");
    expect(r?.text).toBe("6h");
  });

  it("formats hours and days", () => {
    expect(formatStageAge(0.2)).toBe("under 1h");
    expect(formatStageAge(47.9)).toBe("47h");
    expect(formatStageAge(72)).toBe("3d");
  });

  it("gives one next step that matches the workflow", () => {
    // M57: a received order is sent to invoicing from the order page; an order left in picking is compared instead.
    expect(orderRowNextStep(base)).toEqual({ label: "Send to invoicing", href: "/orders/o1" });
    expect(orderRowNextStep({ ...base, status: "PICKING" })).toEqual({ label: "Compare with invoice", href: "/invoicing/o1" });
    expect(orderRowNextStep({ ...base, status: "READY_TO_INVOICE" })).toEqual({ label: "Upload SAP invoice", href: "/invoice-reconciliation/uploads?orderId=o1" });
    expect(orderRowNextStep({ ...base, status: "READY_TO_INVOICE", invoiceState: "FULL" })?.label).toBe("Dispatch");
    expect(orderRowNextStep({ ...base, status: "READY_TO_INVOICE", invoiceState: "FULL", dispatchStatuses: ["DEPARTED"] })?.label).toBe("Record delivery");
    expect(orderRowNextStep({ ...base, status: "READY_TO_INVOICE", invoiceState: "FULL", dispatchStatuses: ["DELIVERED"] })).toEqual({ label: "Mark as Done", href: "/orders/o1" });
    expect(orderRowNextStep({ ...base, status: "READY_TO_INVOICE", completed: true })).toBeNull();
    expect(orderRowNextStep({ ...base, status: "CANCELLED" })).toBeNull();
    // M57 invoice-first stages.
    const sent = { ...base, status: "READY_TO_INVOICE", sentToInvoicing: true };
    expect(orderRowNextStep(sent)).toEqual({ label: "Upload SAP invoice", href: "/invoice-reconciliation/uploads?orderId=o1" });
    expect(orderRowNextStep({ ...sent, invoiceState: "FULL" })).toEqual({ label: "Compare with invoice", href: "/invoicing/o1" });
    expect(orderRowNextStep({ ...sent, invoiceState: "FULL", compared: true })).toEqual({ label: "Plan on a trip", href: "/fulfilment/o1" });
  });
});

describe("M45 navigation links resolve", () => {
  it("every nav href is a real page (no dead links)", async () => {
    const { existsSync } = await import("node:fs");
    const { join } = await import("node:path");
    const root = join(__dirname, "..", "app");
    for (const i of [...NAV_SECTIONS, ...OTHER_PAGES].flatMap((s): { href: string }[] => s.items)) expect(existsSync(join(root, i.href, "page.tsx")), i.href).toBe(true);
    expect(existsSync(join(root, "search", "page.tsx"))).toBe(true);
  });
});
