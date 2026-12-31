import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 90 on the database: which orders count, in which currency, on which day. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M90T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M90 lost sales report on the database", () => {
  const ids = { user: "", customer: "" };
  const at = (s: string) => new Date(s);
  async function order(x: { created: string; compared: boolean; currency?: string; source?: "MANUAL" | "SAP_INVOICE"; isDemo?: boolean; short?: number; superseded?: number; status?: "READY_TO_INVOICE" | "CANCELLED" }) {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const o = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerId: ids.customer, createdById: ids.user, source: x.source ?? "MANUAL", status: x.status ?? "READY_TO_INVOICE", currency: x.currency ?? "USD", isDemo: x.isDemo ?? false,
        createdAt: at(x.created), comparedAt: x.compared ? at("2026-06-20T08:00:00Z") : null, comparedById: x.compared ? ids.user : null,
        lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} apples`, requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2.00" }] },
      },
      select: { id: true, reference: true, lines: { select: { id: true } } },
    });
    for (const [quantity, status] of [[x.short, "CONFIRMED_LOST"], [x.superseded, "SUPERSEDED"]] as const) {
      if (!quantity) continue;
      const difference = await prisma.orderLineInvoiceDifference.create({ data: { orderId: o.id, orderLineId: o.lines[0]!.id, reason: "NOT_AVAILABLE_AT_INVOICING", invoicedQuantity: String(10 - quantity), createdById: ids.user }, select: { id: true } });
      await prisma.unfulfilledDemand.create({
        data: { invoiceDifferenceId: difference.id, orderId: o.id, orderLineId: o.lines[0]!.id, customerId: ids.customer, source: "INVOICE_COMPARISON", productDescriptionSnapshot: "apples", requestedQuantity: "10", foundQuantity: String(10 - quantity), unavailableQuantity: String(quantity), status, cancelledQuantity: String(quantity), confirmedLostQuantity: String(quantity), isDemo: x.isDemo ?? false },
      });
    }
    return o.reference;
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.user = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const where = { customerId: ids.customer };
    await prisma.unfulfilledDemand.deleteMany({ where });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { order: where } });
    await prisma.orderLine.deleteMany({ where: { order: where } });
    await prisma.customerOrder.deleteMany({ where });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.user } });
  });

  it("counts real compared orders only, in one currency, on the Harare day", async () => {
    const { getShortageReport, parseShortageFilters } = await import("@/lib/lost-sales/shortage-report-queries");
    // 22:30 UTC on 9 June is already 10 June in Harare.
    const counted = await order({ created: "2026-06-09T22:30:00Z", compared: true, short: 4, superseded: 7 });
    await order({ created: "2026-06-12T08:00:00Z", compared: true });
    await order({ created: "2026-06-12T08:00:00Z", compared: false });
    await order({ created: "2026-06-12T08:00:00Z", compared: true, source: "SAP_INVOICE" });
    await order({ created: "2026-06-12T08:00:00Z", compared: true, isDemo: true, short: 10 });
    await order({ created: "2026-06-12T08:00:00Z", compared: true, status: "CANCELLED", short: 10 });
    await order({ created: "2026-06-12T08:00:00Z", compared: true, currency: "ZWG", short: 10 });
    await order({ created: "2026-06-05T08:00:00Z", compared: true, short: 10 });
    const params: Record<string, string> = { dateFrom: "2026-06-16", dateTo: "2026-06-10", customerId: ids.customer };
    const f = parseShortageFilters((k) => params[k]);
    expect([f.from, f.to, f.currency, f.period]).toEqual(["2026-06-10", "2026-06-16", "USD", "day"]);
    const r = await getShortageReport(f);
    expect([r.totals.asked, r.totals.lost, r.totals.lostPercent, r.totals.orders, r.waiting]).toEqual([40, 8, 20, 2, 1]);
    expect(r.lines.map((l) => [l.reference, l.day, l.short, l.lost])).toEqual([[counted, "2026-06-10", 4, 8]]);
    expect([r.before.orders, r.before.lost]).toEqual([1, 20]);
    const zwg = await getShortageReport({ ...f, currency: "ZWG" });
    expect([zwg.totals.orders, zwg.totals.lost]).toEqual([1, 20]);
  });
  it("falls back to the last 30 days for anything it cannot read", async () => {
    const { parseShortageFilters } = await import("@/lib/lost-sales/shortage-report-queries");
    const bad: Record<string, string> = { dateFrom: "yesterday", customerId: "'; drop", currency: "EUR", period: "hour" };
    expect(parseShortageFilters((k) => bad[k], at("2026-12-31T23:00:00Z"))).toEqual({ from: "2026-12-03", to: "2027-01-01", currency: "USD", customerId: null, productId: null, period: "day" });
  });
});
