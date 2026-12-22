import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 41 -- the briefing's own queries (ordered / approved value, the approval queue) and the whole briefing
 * assembled through buildDirectorReport, on self-contained demo rows. OFF BY DEFAULT:
 * RUN_DB_INTEGRATION_TESTS=1 npm test (never against production). Rows are removed afterwards.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M41T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M41 Director briefing on the database", () => {
  let adminId = "";
  let customerId = "";
  const orderIds: string[] = [];
  const now = new Date("2025-06-16T12:00:00Z"); // Monday 16 Jun 2025, 14:00 Harare (a past week, so other tests' rows made "today" do not land in it)
  const from = new Date("2025-06-15T22:00:00Z"); // Monday 00:00 Harare
  const to = new Date("2025-06-16T22:00:00Z");

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    customerId = (await prisma.customer.create({ data: { sapCustomerCode: TAG, name: `${TAG} customer`, isDemo: true }, select: { id: true } })).id;
    const mk = async (status: "READY_FOR_APPROVAL" | "APPROVED", currency: string, lines: { qty: string; price: string | null; approved?: string }[], receivedAt: Date, approvedAt: Date | null) => {
      const o = await prisma.customerOrder.create({
        data: {
          reference: generateOrderReference(),
          customerId,
          createdById: adminId,
          source: "MANUAL",
          status,
          currency,
          orderDate: receivedAt,
          receivedAt,
          approvedAt,
          isDemo: true,
          lines: { create: lines.map((l, i) => ({ lineNumber: i + 1, originalProductDescription: `${TAG} item ${i}`, requestedQuantity: l.qty, requestedUnitCode: "EA", customerUnitPrice: l.price, approvedUnitPrice: l.approved ?? null, isDemo: true })) },
        },
        select: { id: true },
      });
      orderIds.push(o.id);
    };
    // Received Monday, waiting for approval: 10 x 15 + 2 x unpriced -> USD 150, 1 unpriced line.
    await mk("READY_FOR_APPROVAL", "USD", [{ qty: "10", price: "15" }, { qty: "2", price: null }], new Date("2025-06-16T06:00:00Z"), null);
    // Received last week, approved Monday at 4 x 20 (approved price wins over customer price 25) -> USD 80.
    await mk("APPROVED", "USD", [{ qty: "4", price: "25", approved: "20" }], new Date("2025-06-10T06:00:00Z"), new Date("2025-06-16T07:00:00Z"));
    // A ZWG order received Monday: counted, never added.
    await mk("READY_FOR_APPROVAL", "ZWG", [{ qty: "1", price: "1000" }], new Date("2025-06-16T08:00:00Z"), null);
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  it("values ordered and approved separately, in USD only, counting unpriced lines and other currencies", async () => {
    const { ladderOrderValues } = await import("@/lib/director/brief-queries");
    const v = await ladderOrderValues({ from, to, label: "Monday" }, true);
    expect(v.ordered.valueUsd).toBe("150.00");
    expect(v.ordered.unpricedLines).toBe(1);
    expect(v.ordered.otherCurrencyOrders).toBe(1);
    expect(v.approved.valueUsd).toBe("80.00");
    // Demo rows are excluded unless asked.
    const live = await ladderOrderValues({ from, to, label: "Monday" }, false);
    expect(live.ordered.orders).toBe(0);
  });

  it("lists orders waiting for approval, most valuable first, with no USD value for other currencies", async () => {
    const { ordersAwaitingApproval } = await import("@/lib/director/brief-queries");
    const q = await ordersAwaitingApproval(now, true);
    const mine = q.rows.filter((r) => r.customer === `${TAG} customer`);
    expect(mine).toHaveLength(2);
    expect(mine[0].valueUsd).toBe("150.00");
    expect(mine[1].valueUsd).toBeNull();
  });

  it("assembles the briefing for the page and leaves cost figures out without permission", async () => {
    const { buildDirectorReport } = await import("@/lib/director/build");
    const withCosts = await buildDirectorReport("mon", "2025-06-16", now, true, { canSeeCosts: true });
    expect(withCosts.brief).toBeDefined();
    expect(withCosts.brief!.ladder.map((s) => s.key)).toEqual(["ordered", "approved", "delivered", "invoiced", "collected"]);
    expect(withCosts.brief!.ladder[4].value).toBeNull();
    expect(withCosts.brief!.money.some((f) => f.key === "contribution")).toBe(true);
    expect(withCosts.brief!.needsYou.some((r) => r.kind === "order-approval" && r.record.includes(`${TAG} customer`))).toBe(true);

    const noCosts = await buildDirectorReport("mon", "2025-06-16", now, true, { canSeeCosts: false });
    expect(noCosts.brief!.canSeeCosts).toBe(false);
    expect(noCosts.brief!.money.some((f) => f.key === "contribution")).toBe(false);
    expect(noCosts.brief!.sentences.some((s) => s.text.startsWith("Contribution"))).toBe(false);
    expect(noCosts.brief!.needsYou.some((r) => r.kind === "missing-costs")).toBe(false);

    // M42/M44: the evidence sections are built on their own (streamed by the page) and follow the same cost permission.
    const { buildDirectorAnalysis } = await import("@/lib/director/analysis-build");
    const aCosts = (await buildDirectorAnalysis("mon", "2025-06-16", now, true, true))!;
    const aNoCosts = (await buildDirectorAnalysis("mon", "2025-06-16", now, true, false))!;
    expect(aCosts.flow.stages.map((st) => st.key)).toEqual(["to-picking", "picking", "to-departure", "on-road"]);
    expect(aCosts.canSeeCosts).toBe(true);
    expect(aNoCosts.canSeeCosts).toBe(false);
    expect(aNoCosts.trips.every((t) => t.contributionUsd === null && t.goodsCostUsd === null && t.costPerDropUsd === null && t.costPerKmUsd === null)).toBe(true);
    expect(aNoCosts.insights.some((i) => i.ruleId === "route-low-contribution" || i.ruleId === "trip-cost-outlier")).toBe(false);
    // M44: the reused intelligence reports and the live trip status are part of the sections.
    expect(Array.isArray(aCosts.productDeclines.rows)).toBe(true);
    expect(aCosts.tripStatus.settlementDueHours).toBeGreaterThanOrEqual(0);
    expect(aCosts.deliveries.deliveries).toBeGreaterThanOrEqual(0);

    // The Excel export path builds no brief.
    const exportReport = await buildDirectorReport("mon", "2025-06-16", now, true);
    expect(exportReport.brief).toBeUndefined();
  });
});
