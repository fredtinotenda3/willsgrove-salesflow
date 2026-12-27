import { describe, expect, it } from "vitest";

/** M61: the reset, run for real against whatever the sandbox database holds, then rolled back. */
const ROLLBACK = new Error("rollback");
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";

describe.skipIf(!RUN)("M61 reset for recompare", () => {
  it("leaves no trip, invoice or comparison, and keeps every order, line, product and customer", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { applyRecompare, countsOf, readRecompare } = await import("@/lib/reset/recompare");
    const { countAwaitingComparison } = await import("@/lib/invoice-first/compare");
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "ADMINISTRATOR" }, select: { id: true } });
    const awaiting = await countAwaitingComparison(true);
    const report: Record<string, unknown> = {};
    await expect(
      prisma.$transaction(async (tx) => {
        const keep = async () => ({ orders: await tx.customerOrder.count(), lines: await tx.orderLine.count(), products: await tx.product.count(), customers: await tx.customer.count() });
        const before = await keep();
        const read = await readRecompare(tx);
        report.removed = Object.fromEntries(Object.entries(countsOf(read.rows)).filter(([, n]) => n > 0));
        await applyRecompare(tx, read, admin.id);
        expect(await keep()).toEqual(before);
        expect(await tx.trip.count()).toBe(0);
        expect(await tx.dispatchRecord.count()).toBe(0);
        expect(await tx.sapInvoice.count()).toBe(0);
        expect(await tx.invoiceDocument.count()).toBe(0);
        expect(await tx.customerOrder.count({ where: { comparedAt: { not: null } } })).toBe(0);
        expect(await tx.unfulfilledDemand.count({ where: { source: "INVOICE_COMPARISON" } })).toBe(0);
        for (const o of read.orders.filter((x) => x.markSent)) {
          const row = await tx.customerOrder.findUniqueOrThrow({ where: { id: o.id }, select: { status: true, sentToInvoicingAt: true } });
          expect(row.status).toBe("READY_TO_INVOICE");
          expect(row.sentToInvoicingAt).not.toBeNull();
        }
        const second = await readRecompare(tx);
        expect(Object.values(countsOf(second.rows)).every((n) => n === 0)).toBe(true);
        report.orders = read.orders.length;
        report.marked = read.orders.filter((x) => x.markSent).length;
        throw ROLLBACK;
      }, { timeout: 120_000, maxWait: 20_000 })
    ).rejects.toBe(ROLLBACK);
    console.log("awaiting before", awaiting, JSON.stringify(report));
  }, 150_000);

  it("M65: puts every live order back to Received, and the steps always add up to the total", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { applyRecompare, countsOf, readRecompare } = await import("@/lib/reset/recompare");
    const { ORDER_STEP_WHERE } = await import("@/lib/order-stage-where");
    const admin = await prisma.user.findFirstOrThrow({ where: { role: "ADMINISTRATOR" }, select: { id: true } });
    await expect(
      prisma.$transaction(async (tx) => {
        const steps = async () => {
          const ids = await Promise.all(Object.values(ORDER_STEP_WHERE).map(async (where) => (await tx.customerOrder.findMany({ where, select: { id: true } })).map((o) => o.id)));
          expect(new Set(ids.flat()).size).toBe(ids.flat().length); // no order in two steps
          expect(ids.flat().length).toBe(await tx.customerOrder.count()); // none left out
          return Object.fromEntries(Object.keys(ORDER_STEP_WHERE).map((k, i) => [k, ids[i]!.length]));
        };
        const before = await steps();
        const lines = await tx.orderLine.findMany({ orderBy: { id: "asc" } });
        const read = await readRecompare(tx, "RECEIVED");
        await applyRecompare(tx, read, admin.id, "RECEIVED");
        const after = await steps();
        expect(after).toMatchObject({ RECEIVED: read.orders.filter((o) => o.comparable).length, TO_COMPARE: 0, READY_TO_DISPATCH: 0, DISPATCHED: 0, DELIVERED: 0, CLOSED: before.CLOSED, NOT_ACCEPTED: before.NOT_ACCEPTED });
        expect(await tx.pickingSession.count({ where: { orderId: { in: read.orders.map((o) => o.id) } } })).toBe(0);
        expect(await tx.orderLine.findMany({ orderBy: { id: "asc" } })).toEqual(lines); // no line changes
        expect(Object.values(countsOf((await readRecompare(tx, "RECEIVED")).rows)).every((n) => n === 0)).toBe(true);
        console.log("steps", JSON.stringify(before), JSON.stringify(after));
        throw ROLLBACK;
      }, { timeout: 120_000, maxWait: 20_000 })
    ).rejects.toBe(ROLLBACK);
  }, 150_000);
});
