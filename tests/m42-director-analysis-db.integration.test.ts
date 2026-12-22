import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 42 -- the Flow / Supply / Customers queries on the database, through the real picking code: an approved
 * order picked short (10 requested, 6 found, 4 unavailable). OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 npm test
 * (never against production). Self-contained demo rows, removed afterwards.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M42T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M42 Director analysis on the database", () => {
  let adminId = "";
  let customerId = "";
  let orderId = "";
  let sessionId = "";
  const now = new Date();
  const w = { from: new Date(now.getTime() - 6 * 3_600_000), to: new Date(now.getTime() + 3_600_000), label: "test window" };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const { startPickingSession } = await import("@/lib/picking/start-picking");
    const { recordPickedLine } = await import("@/lib/picking/record-picked-line");
    const { completePickingSession } = await import("@/lib/picking/complete-picking");
    const { authorizePickingSession } = await import("@/lib/picking/authorize-picking");
    adminId = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    customerId = (await prisma.customer.create({ data: { sapCustomerCode: TAG, name: `${TAG} customer`, isDemo: true }, select: { id: true } })).id;
    const order = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(),
        customerId,
        createdById: adminId,
        source: "MANUAL",
        status: "APPROVED",
        currency: "USD",
        orderDate: new Date(now.getTime() - 4 * 3_600_000),
        receivedAt: new Date(now.getTime() - 4 * 3_600_000),
        approvedAt: new Date(now.getTime() - 3 * 3_600_000),
        isDemo: true,
        lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} cabbage`, requestedQuantity: "10.0000", requestedUnitCode: "EA", customerUnitPrice: "2.0000", approvedUnitPrice: "2.0000", isDemo: true }] },
      },
      select: { id: true, lines: { select: { id: true } } },
    });
    orderId = order.id;
    const started = await startPickingSession(order.id, adminId);
    if (!started.ok) throw new Error(started.message);
    sessionId = started.session.id;
    const rec = await recordPickedLine(sessionId, order.lines[0].id, "6.0000", "4.0000", undefined, adminId);
    if (rec && typeof rec === "object" && "ok" in rec && !rec.ok) throw new Error(String((rec as { message?: string }).message));
    const completed = await completePickingSession(sessionId, adminId);
    if (!completed.ok) throw new Error(completed.message);
    const authorized = await authorizePickingSession(sessionId, adminId);
    if (!authorized.ok) throw new Error(authorized.message);
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.lostSaleRecord.deleteMany({ where: { unfulfilledDemand: { orderId } } });
    await prisma.customerDecisionEvent.deleteMany({ where: { unfulfilledDemand: { orderId } } });
    await prisma.unfulfilledDemand.deleteMany({ where: { orderId } });
    await prisma.orderHandover.deleteMany({ where: { pickingSessionId: sessionId } });
    await prisma.pickingLine.deleteMany({ where: { pickingSessionId: sessionId } });
    await prisma.pickingSession.deleteMany({ where: { orderId } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId } });
    await prisma.orderLine.deleteMany({ where: { orderId } });
    await prisma.customerOrder.deleteMany({ where: { id: orderId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
    await prisma.auditEvent.deleteMany({ where: { actorId: adminId } });
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  it("measures waiting to pick (received -> picking started) and picking from record timestamps", async () => {
    const { flowEvents } = await import("@/lib/director/analysis-queries");
    const mine = (await flowEvents(w, true)).filter((e) => e.orderId === orderId);
    // M43: no approval step is measured -- SalesFlow does not record one.
    expect(mine.map((e) => e.stage).sort()).toEqual(["picking", "to-picking"]);
    const wait = mine.find((e) => e.stage === "to-picking")!;
    const hours = (wait.end.getTime() - wait.start.getTime()) / 3_600_000;
    expect(hours).toBeGreaterThan(3.9); // received 4 h before the test started picking
    expect(hours).toBeLessThan(4.5);
    expect(mine.some((e) => e.stage === "picking")).toBe(true);
    // Demo rows are excluded unless asked.
    expect((await flowEvents(w, false)).some((e) => e.orderId === orderId)).toBe(false);
  });

  it("finds the short line with its USD value and counts the order as waiting to leave", async () => {
    const { shortLines, flowWip } = await import("@/lib/director/analysis-queries");
    const l = (await shortLines(w, true)).find((x) => x.orderId === orderId)!;
    expect(l).toMatchObject({ customer: `${TAG} customer`, requested: 10, found: 6, unavailable: 4, priceUsd: 2 });
    const before = await flowWip(now, false);
    const withDemo = await flowWip(now, true);
    expect(withDemo["to-departure"].count + withDemo.picking.count).toBeGreaterThan(before["to-departure"].count + before.picking.count);
  });
});
