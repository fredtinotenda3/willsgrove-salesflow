import { describe, it, expect } from "vitest";

/**
 * Milestone 49 (redesign Stage 5) -- the Director page, the Orders list, search and the trips cost rule on a
 * database with no business data at all (a new installation, or a new period before anything happened).
 * Nothing may crash, no figure may be NaN, nothing unknown may read as zero, and no insight or trend may appear
 * without data behind it.
 *
 * OFF BY DEFAULT, and only against an EMPTY database: EMPTY_DB_TESTS=1 RUN_DB_INTEGRATION_TESTS=1 with
 * DATABASE_URL pointing at a freshly migrated database (never production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1" && process.env.EMPTY_DB_TESTS === "1";
const now = new Date("2026-12-22T10:00:00+02:00");

function noNaN(value: unknown, path = "root"): void {
  if (typeof value === "number") expect(Number.isNaN(value), path).toBe(false);
  else if (typeof value === "string") expect(/NaN|undefined/.test(value), `${path}: ${value}`).toBe(false);
  else if (Array.isArray(value)) value.forEach((v, i) => noNaN(v, `${path}[${i}]`));
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) noNaN(v, `${path}.${k}`);
}

describe.skipIf(!RUN)("M49 empty database", () => {
  it("is really empty", async () => {
    const { prisma } = await import("@/lib/prisma");
    expect(await prisma.customerOrder.count()).toBe(0);
    expect(await prisma.trip.count()).toBe(0);
  });

  it("builds the Director brief for a day, a week and a month without inventing anything", async () => {
    const { buildDirectorReport } = await import("@/lib/director/build");
    for (const [view, anchor] of [["mon", "2026-12-14"], ["week", "2026-12-14"], ["month", "2026-12-01"]] as const) {
      for (const canSeeCosts of [true, false]) {
        const r = await buildDirectorReport(view, anchor, now, false, { canSeeCosts });
        const b = r.brief!;
        noNaN(b, `${view}.brief`);
        // Collected cash is not tracked: never a number, let alone zero.
        expect(b.ladder.find((s) => s.key === "collected")!.value).toBeNull();
        // Approval is not recorded in this business: shown as unavailable, not as 0.
        const approved = b.ladder.find((s) => s.key === "approved")!;
        expect(approved.value).toBeNull();
        expect(approved.basis).toBe("UNAVAILABLE");
        const contribution = b.money.find((f) => f.key === "contribution");
        if (canSeeCosts) {
          expect(contribution, "contribution figure present for cost viewers").toBeDefined();
          expect(contribution!.value === null || contribution!.basis !== "ACTUAL" || contribution!.value !== "0.00").toBe(true);
        } else {
          expect(contribution).toBeUndefined();
        }
        expect(b.needsYou).toEqual([]);
        expect(b.sentences.some((s) => /profit/i.test(s.text))).toBe(false);
      }
    }
  });

  it("builds the evidence sections with no insights, trends or trips", async () => {
    const { buildDirectorAnalysis } = await import("@/lib/director/analysis-build");
    for (const view of ["week", "month"] as const) {
      const a = (await buildDirectorAnalysis(view, view === "week" ? "2026-12-14" : "2026-12-01", now, false, true))!;
      noNaN(a, `${view}.analysis`);
      expect(a.insights).toEqual([]);
      expect(a.trips).toEqual([]);
      expect(a.routes).toEqual([]);
      expect(a.repeatShortages).toEqual([]);
      expect(a.customers).toEqual([]);
      expect(a.productDeclines.rows).toEqual([]);
      expect(a.deliveries.deliveries).toBe(0);
    }
  });

  it("lists no orders and finds nothing, without errors", async () => {
    const { listOrders, parseOrderListQuery } = await import("@/lib/order-queries");
    const parsed = parseOrderListQuery(new URLSearchParams());
    if (!parsed.ok) throw new Error(parsed.message);
    const r = await listOrders(parsed.query);
    expect(r.orders).toEqual([]);
    expect(r.pagination).toMatchObject({ totalItems: 0, totalPages: 1 });
    const { globalSearch } = await import("@/lib/search/global-search");
    const s = (await globalSearch("anything"))!;
    expect(Object.values(s.hits).every((h) => h.length === 0)).toBe(true);
  });

  it("M52: lists no order waiting for an invoice, and a check runs cleanly without reminding anyone", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { listWaitingOrders, runAgeingCheck } = await import("@/lib/invoice-ageing/service");
    expect((await listWaitingOrders()).rows).toEqual([]);
    const r = await runAgeingCheck("MANUAL");
    expect(r).toMatchObject({ ran: true, ordersWaiting: 0, alertsRaised: 0, notificationsSent: 0 });
    await prisma.invoiceAgeingRun.deleteMany({});
  });

  it("M53: the invoiced revenue report is empty, with costs or without, and invents no figure", async () => {
    const { getInvoicedRevenueReport } = await import("@/lib/invoiced-revenue/report");
    for (const canSeeCosts of [true, false]) {
      const r = await getInvoicedRevenueReport({ from: "2026-12-01", to: "2026-12-14", canSeeCosts, withLines: true });
      expect(r.revenue).toEqual([]);
      expect(r.customers).toEqual([]);
      expect(r.variance).toEqual({ summary: [], rows: [] });
      expect(r.lost.buckets).toEqual([]);
      expect(r.lines).toEqual([]);
      expect(r.profit).toEqual(canSeeCosts ? [] : null);
    }
  });
  it("M54: the customer portal answers cleanly with no customers, logins, products or orders", async () => {
    const { verifyPortalLogin, checkPortalLink, portalAccountForCustomer } = await import("@/lib/portal/accounts");
    const { resolvePortalSession } = await import("@/lib/portal/session");
    const { newPortalToken } = await import("@/lib/portal/core");
    const { listDrafts, listOrders, searchCatalogue, getOrder, getDraft } = await import("@/lib/portal/ordering");
    expect(await verifyPortalLogin("nobody@example.test", "whatever password", "203.0.113.9")).toMatchObject({ ok: false, status: 401 });
    expect(await checkPortalLink(newPortalToken().token, "INVITE")).toMatchObject({ ok: false });
    expect(await resolvePortalSession("not-a-cookie")).toBeNull();
    expect(await portalAccountForCustomer("cempty000000000000000000")).toBeNull();
    const ghost = { sessionId: "s", accountId: "cempty000000000000000000", accountName: "x", email: "x@example.test", customerId: "cempty000000000000000001", customerName: "x", pricesVisible: true };
    expect(await listDrafts(ghost)).toEqual([]);
    expect(await listOrders(ghost, {})).toEqual({ rows: [], total: 0, page: 1, pages: 1 });
    expect(await searchCatalogue(ghost, "butternut")).toEqual({ items: [], currency: null });
    expect(await getOrder(ghost, "cempty000000000000000002")).toBeNull();
    expect(await getDraft(ghost, "cempty000000000000000003")).toBeNull();
    const { prisma } = await import("@/lib/prisma");
    await prisma.portalAuthAttempt.deleteMany({});
  });
  it("M55: uploads, saved lists, frequent products and notices are empty without errors", async () => {
    const { listSavedLists, frequentProducts, getSavedList } = await import("@/lib/portal/lists");
    const { listNotices, unreadNoticeCount, syncPortalNotifications } = await import("@/lib/portal/notifications");
    const { portalDocumentFor } = await import("@/lib/portal/upload");
    const { listPoIntakeDocuments } = await import("@/lib/po-intake-queries");
    const ghost = { sessionId: "s", accountId: "cempty000000000000000000", accountName: "x", email: "x@example.test", customerId: "cempty000000000000000001", customerName: "x", pricesVisible: true };
    expect(await listSavedLists(ghost)).toEqual([]);
    expect(await getSavedList(ghost, "cempty000000000000000004")).toBeNull();
    expect(await frequentProducts(ghost)).toEqual([]);
    expect(await syncPortalNotifications(ghost, { force: true })).toBe(0);
    expect(await listNotices(ghost)).toEqual([]);
    expect(await unreadNoticeCount(ghost)).toBe(0);
    expect(await portalDocumentFor(ghost, "cempty000000000000000005")).toBeNull();
    expect(await listPoIntakeDocuments()).toEqual([]);
  });
});
