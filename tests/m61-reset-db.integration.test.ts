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
});
