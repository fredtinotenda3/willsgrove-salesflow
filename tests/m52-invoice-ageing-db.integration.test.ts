import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";

/**
 * Milestone 52 -- invoice ageing on the database: the waiting list, who is reminded, one reminder per order and
 * level, the activity throttle, the capturer setting, the clock stopping on an invoice or a closing reason, demo
 * orders, and the cron route's secret. OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 *
 * Other waiting orders already in the database are reminded by a first, baseline check, so every assertion below
 * concerns this test's own orders only.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M52T${Date.now().toString(36).toUpperCase()}`;
const H = 3_600_000;

describe.skipIf(!RUN)("M52 invoice ageing on the database", () => {
  const ids = { admin: "", verifier: "", sales: "", inactiveManager: "", customer: "", product: "" };
  const orders: Record<string, { id: string; reference: string; lines: string[] }> = {};
  const startedAt = new Date();

  async function makeOrder(key: string, opts: { hoursAgo: number; isDemo?: boolean }) {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const { startPickingSession } = await import("@/lib/picking/start-picking");
    const { recordPickedLine } = await import("@/lib/picking/record-picked-line");
    const { completePickingSession } = await import("@/lib/picking/complete-picking");
    const { authorizePickingSession } = await import("@/lib/picking/authorize-picking");
    const order = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(),
        customerPoReference: `PO-${TAG}-${key}`,
        customerId: ids.customer,
        createdById: ids.sales,
        salespersonId: ids.sales,
        source: "MANUAL",
        status: "RECEIVED",
        currency: "USD",
        receivedAt: new Date(Date.now() - (opts.hoursAgo + 2) * H),
        isDemo: opts.isDemo ?? false,
        lines: {
          create: [
            { lineNumber: 1, originalProductDescription: `${TAG} apples`, productId: ids.product, requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2.00" },
            { lineNumber: 2, originalProductDescription: `${TAG} pears`, requestedQuantity: "6", requestedUnitCode: "KG", customerUnitPrice: "3.00" },
          ],
        },
      },
      select: { id: true, reference: true, lines: { orderBy: { lineNumber: "asc" }, select: { id: true } } },
    });
    const s = await startPickingSession(order.id, ids.admin);
    if (!s.ok) throw new Error(s.message);
    await recordPickedLine(s.session.id, order.lines[0]!.id, "10.0000", "0.0000", undefined, ids.admin);
    await recordPickedLine(s.session.id, order.lines[1]!.id, "6.0000", "0.0000", undefined, ids.admin);
    const c = await completePickingSession(s.session.id, ids.admin);
    if (!c.ok) throw new Error(c.message);
    const a = await authorizePickingSession(s.session.id, ids.admin);
    if (!a.ok) throw new Error(a.message);
    await setClock(order.id, opts.hoursAgo);
    orders[key] = { id: order.id, reference: order.reference, lines: order.lines.map((l) => l.id) };
    return orders[key]!;
  }
  async function setClock(orderId: string, hoursAgo: number) {
    const { prisma } = await import("@/lib/prisma");
    await prisma.pickingSession.updateMany({ where: { orderId, status: "AUTHORIZED" }, data: { authorizedAt: new Date(Date.now() - hoursAgo * H) } });
  }
  const rowFor = async (key: string) => {
    const { listWaitingOrders } = await import("@/lib/invoice-ageing/service");
    return (await listWaitingOrders()).rows.find((r) => r.orderId === orders[key]!.id);
  };
  const notes = async (userId: string, key: string) => {
    const { prisma } = await import("@/lib/prisma");
    return prisma.notification.findMany({ where: { userId, type: "INVOICE_AGEING", link: { startsWith: `/orders/${orders[key]!.id}` } }, orderBy: { createdAt: "asc" }, select: { title: true, message: true } });
  };

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const user = (suffix: string, role: "ADMINISTRATOR" | "SALES_MANAGER" | "SALESPERSON", extra: object = {}) =>
      prisma.user.create({ data: { name: `${TAG} ${suffix}`, email: `${TAG.toLowerCase()}-${suffix}@example.test`, passwordHash: "x", role, ...extra }, select: { id: true } }).then((u) => u.id);
    ids.admin = await user("admin", "ADMINISTRATOR");
    ids.verifier = await user("verifier", "SALESPERSON", { canReconcileInvoices: true });
    ids.sales = await user("sales", "SALESPERSON");
    ids.inactiveManager = await user("gone", "SALES_MANAGER", { status: "INACTIVE" });
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}APL`, itemName: `${TAG} apples` }, select: { id: true } })).id;

    // Baseline: remind whatever else is already waiting, so later checks only concern this test's orders.
    const { runAgeingCheck } = await import("@/lib/invoice-ageing/service");
    await runAgeingCheck("MANUAL");
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { removeInvoicesForOrders } = await import("./helpers/invoice-before-dispatch");
    const orderIds = Object.values(orders).map((o) => o.id);
    await prisma.systemSetting.deleteMany({ where: { key: "invoicing.ageingRemindCapturer" } });
    await prisma.invoiceAgeingAlert.deleteMany({ where: { orderId: { in: orderIds } } });
    const runs = await prisma.invoiceAgeingRun.findMany({ where: { startedAt: { gte: startedAt } }, select: { id: true } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ entityType: "InvoiceAgeingRun", entityId: { in: runs.map((r) => r.id) } }, { actorId: { in: [ids.admin, ids.sales, ids.verifier] } }] } });
    await removeInvoicesForOrders(orderIds);
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { orderId: { in: orderIds } } });
    const sessions = await prisma.pickingSession.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } });
    await prisma.pickingLine.deleteMany({ where: { pickingSessionId: { in: sessions.map((s) => s.id) } } });
    await prisma.pickingSession.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: { in: [ids.admin, ids.verifier, ids.sales, ids.inactiveManager] } } }); // notifications cascade
  });

  it("lists an order waiting since picking was authorised, with its wait, level and next threshold", async () => {
    await makeOrder("a", { hoursAgo: 30 });
    const row = await rowFor("a");
    expect(row).toMatchObject({ status: "APPROACHING", partiallyInvoiced: false, waitingLines: 2, totalLines: 2, remindable: true, alerts: [] });
    expect(row!.capturedBy?.id).toBe(ids.sales);
    expect(row!.next?.level).toBe("OVERDUE");
    expect(Math.round(row!.waitedMs / H)).toBe(30);
  });

  it("reminds managers, administrators and invoice verifiers once -- not inactive users, not the capturer by default", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { runAgeingCheck } = await import("@/lib/invoice-ageing/service");
    const r = await runAgeingCheck("MANUAL");
    expect(r).toMatchObject({ ran: true });
    expect(await prisma.invoiceAgeingAlert.findMany({ where: { orderId: orders.a!.id }, select: { level: true, hoursWaiting: true, thresholdHours: true } })).toEqual([
      { level: "APPROACHING", hoursWaiting: 30, thresholdHours: 24 },
    ]);
    const adminNotes = await notes(ids.admin, "a");
    expect(adminNotes).toHaveLength(1);
    expect(adminNotes[0]!.title).toBe(`Approaching: order ${orders.a!.reference} waiting 1 d 6 h for its SAP invoice`);
    expect(adminNotes[0]!.message).toContain(`PO-${TAG}-a`);
    expect(await notes(ids.verifier, "a")).toHaveLength(1);
    expect(await notes(ids.sales, "a")).toHaveLength(0);
    expect(await notes(ids.inactiveManager, "a")).toHaveLength(0);
    if (r.ran) expect(await prisma.auditEvent.count({ where: { action: "INVOICE_AGEING_REMINDERS_SENT", entityId: r.runId } })).toBe(1);
  });

  it("never repeats a reminder, and activity checks wait 15 minutes", async () => {
    const { runAgeingCheck } = await import("@/lib/invoice-ageing/service");
    expect(await runAgeingCheck("ACTIVITY")).toEqual({ ran: false, reason: "Checked recently." });
    await runAgeingCheck("MANUAL");
    expect(await notes(ids.admin, "a")).toHaveLength(1);
    expect((await rowFor("a"))!.alerts.map((x) => x.level)).toEqual(["APPROACHING"]);
  });

  it("reminds again at the next threshold, keeping the history", async () => {
    const { runAgeingCheck } = await import("@/lib/invoice-ageing/service");
    // Same clock, measured 50 hours after it started (moving the authorisation time would start a new clock).
    const row = await rowFor("a");
    const later = new Date(new Date(row!.clockStartedAt).getTime() + 50 * H);
    await runAgeingCheck("MANUAL", later);
    expect((await notes(ids.admin, "a")).map((n) => n.title.split(":")[0])).toEqual(["Approaching", "Overdue"]);
  });

  it("an order first seen when already significantly overdue gets one reminder, not three", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { runAgeingCheck } = await import("@/lib/invoice-ageing/service");
    await makeOrder("late", { hoursAgo: 100 });
    await runAgeingCheck("MANUAL");
    expect(await prisma.invoiceAgeingAlert.findMany({ where: { orderId: orders.late!.id }, select: { level: true } })).toEqual([{ level: "SIGNIFICANTLY_OVERDUE" }]);
    expect(await notes(ids.verifier, "late")).toHaveLength(1);
  });

  it("re-authorised picking starts a new clock", async () => {
    const { runAgeingCheck } = await import("@/lib/invoice-ageing/service");
    await setClock(orders.late!.id, 26);
    const row = await rowFor("late");
    expect(row).toMatchObject({ status: "APPROACHING", alerts: [] });
    await runAgeingCheck("MANUAL");
    expect((await rowFor("late"))!.alerts.map((x) => x.level)).toEqual(["APPROACHING"]);
  });

  it("with the setting on, the capturer and salesperson are reminded about their own orders too", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { runAgeingCheck } = await import("@/lib/invoice-ageing/service");
    await prisma.systemSetting.upsert({ where: { key: "invoicing.ageingRemindCapturer" }, create: { key: "invoicing.ageingRemindCapturer", value: 1 }, update: { value: 1 } });
    await makeOrder("own", { hoursAgo: 49 });
    await runAgeingCheck("MANUAL");
    expect(await notes(ids.sales, "own")).toHaveLength(1);
    expect(await notes(ids.sales, "a")).toHaveLength(0); // nothing new was due on order a
    await prisma.systemSetting.deleteMany({ where: { key: "invoicing.ageingRemindCapturer" } });
  });

  it("stops the clock line by line: a partial invoice keeps it running, 'still to be invoiced' too, a closing reason stops it", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { invoiceBeforeDispatch } = await import("./helpers/invoice-before-dispatch");
    const { recordDifferenceReason } = await import("@/lib/invoice-differences/service");
    const a = orders.a!;
    await invoiceBeforeDispatch(a.id, ids.admin, [{ orderLineId: a.lines[0]!, quantity: "10.0000" }, { orderLineId: a.lines[1]!, quantity: "4.0000" }]);
    expect(await rowFor("a")).toMatchObject({ partiallyInvoiced: true, waitingLines: 1, totalLines: 2 });

    const admin = { id: ids.admin, role: "ADMINISTRATOR" };
    expect(await recordDifferenceReason(a.lines[1]!, "AWAITING_FURTHER_INVOICE", null, admin)).toEqual({ ok: true });
    expect(await rowFor("a")).toBeDefined();
    expect(await recordDifferenceReason(a.lines[1]!, "CUSTOMER_REDUCED_AT_INVOICING", null, admin)).toEqual({ ok: true });
    expect(await rowFor("a")).toBeUndefined();
    // The reminders it already had are kept.
    expect(await prisma.invoiceAgeingAlert.count({ where: { orderId: a.id } })).toBe(2);
  });

  it("an order invoiced in full leaves the list; demo orders are never listed", async () => {
    const { invoiceBeforeDispatch } = await import("./helpers/invoice-before-dispatch");
    const own = orders.own!;
    await invoiceBeforeDispatch(own.id, ids.admin, [{ orderLineId: own.lines[0]!, quantity: "10.0000" }, { orderLineId: own.lines[1]!, quantity: "6.0000" }]);
    expect(await rowFor("own")).toBeUndefined();
    await makeOrder("demo", { hoursAgo: 120, isDemo: true });
    expect(await rowFor("demo")).toBeUndefined();
  });

  it("the cron route refuses calls without the secret, and runs with it", async () => {
    const { GET } = await import("@/app/api/cron/invoice-ageing/route");
    const call = (auth?: string) => GET(new NextRequest("http://localhost/api/cron/invoice-ageing", { headers: auth ? { authorization: auth } : {} }));
    const saved = process.env.CRON_SECRET;
    try {
      delete process.env.CRON_SECRET;
      expect((await call("Bearer anything")).status).toBe(503);
      process.env.CRON_SECRET = "test-cron-secret-0123456789";
      expect((await call()).status).toBe(401);
      expect((await call("Bearer wrong-secret-0123456789xx")).status).toBe(401);
      const ok = await call("Bearer test-cron-secret-0123456789");
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ success: true, result: { ran: true } });
    } finally {
      if (saved === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = saved;
    }
  });
});
