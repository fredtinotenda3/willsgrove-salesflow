import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addDays } from "@/lib/outlook/analysis";

/**
 * Milestone 71 -- the business outlook on a real database: which records count, and a recommendation taken into the
 * Management Action Centre. The clock is moved to a year with no other records, so the figures are only this test's.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M71T${Date.now().toString(36).toUpperCase()}`;
const TODAY = "2041-05-15"; // a Wednesday
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe.skipIf(!RUN)("M71 business outlook", () => {
  const ids = { admin: "", batch: "", big: "", small: "", product: "" };
  let n = 0;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${TODAY}T08:00:00Z`) });
    const { prisma } = await import("@/lib/prisma");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG}@example.test`.toLowerCase(), passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.admin, columnMapping: {}, totalRows: 0, importedInvoiceCount: 0, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}TOM`, itemName: `${TAG} Tomatoes`, unitOfMeasure: "KG" }, select: { id: true } })).id;
    const customer = (s: string) => prisma.customer.create({ data: { name: `${TAG} ${s}`, sapCustomerCode: `${TAG}-${s}`, currencyCode: "USD" }, select: { id: true } }).then((c) => c.id);
    ids.big = await customer("BIG");
    ids.small = await customer("SMALL");

    const invoice = (date: string, customerId: string, net: number, o: { currency?: string; cancelled?: boolean; demo?: boolean; proven?: boolean } = {}) =>
      prisma.sapInvoice.create({ data: { importBatchId: ids.batch, sapDocNum: `${TAG}-${++n}`, matchedCustomerId: customerId, invoiceDate: new Date(`${date}T00:00:00Z`), currencyCode: o.currency ?? "USD", subtotal: net, taxTotal: o.proven === false ? null : 0, total: o.proven === false ? null : net, isCancelledOrReversed: o.cancelled ?? false, isDemo: o.demo ?? false, rawSourceData: {}, lines: { create: [{ lineNumber: 1, sapItemCode: `${TAG}TOM`, sapItemDescription: "Tomatoes", quantityInvoiced: net / 2, unitOfMeasure: "KG", unitPrice: 2, lineTotal: net, rawSourceData: {}, matchStatus: "UNMATCHED" }] } } });
    const order = async (date: string, customerId: string, quantity: number, missing: number, o: { demo?: boolean; status?: "READY_TO_INVOICE" | "CANCELLED" } = {}) => {
      const row = await prisma.customerOrder.create({ data: { reference: `ORD-${TAG}-${++n}`, customerId, createdById: ids.admin, source: "EMAIL", currency: "USD", status: o.status ?? "READY_TO_INVOICE", isDemo: o.demo ?? false, orderDate: new Date(`${date}T00:00:00Z`), comparedAt: new Date(`${date}T10:00:00Z`), lines: { create: [{ lineNumber: 1, productId: ids.product, sapItemCodeSnapshot: `${TAG}TOM`, originalProductDescription: "tomatoes", requestedQuantity: quantity, requestedUnitCode: "KG", approvedUnitPrice: "2.00" }] } }, select: { id: true, lines: { select: { id: true } } } });
      if (!missing) return;
      const difference = await prisma.orderLineInvoiceDifference.create({ data: { orderId: row.id, orderLineId: row.lines[0]!.id, invoicedQuantity: quantity - missing, reason: "NOT_AVAILABLE_AT_INVOICING", createdById: ids.admin }, select: { id: true } });
      await prisma.unfulfilledDemand.create({ data: { source: "INVOICE_COMPARISON", invoiceDifferenceId: difference.id, orderId: row.id, orderLineId: row.lines[0]!.id, customerId, productDescriptionSnapshot: "Tomatoes", requestedQuantity: quantity, foundQuantity: quantity - missing, unavailableQuantity: missing, confirmedLostQuantity: missing } });
    };
    for (let w = 0; w < 18; w++) {
      const day = addDays("2041-05-07", -7 * w); // last week and the 17 before
      await invoice(day, ids.big, 300);
      await order(day, ids.big, 200, 50);
      if (w >= 5) {
        await invoice(day, ids.small, 100);
        await order(day, ids.small, 50, 0);
      }
    }
    // None of these may count.
    await invoice("2041-05-08", ids.big, 9000, { cancelled: true });
    await invoice("2041-05-08", ids.big, 9000, { demo: true });
    await invoice("2041-05-08", ids.big, 9000, { proven: false });
    await invoice("2041-05-08", ids.big, 7000, { currency: "ZWG" });
    await order("2041-05-08", ids.big, 9000, 0, { demo: true });
    await order("2041-05-08", ids.big, 9000, 0, { status: "CANCELLED" });
  });

  afterAll(async () => {
    vi.useRealTimers();
    const { prisma } = await import("@/lib/prisma");
    const customers = [ids.big, ids.small];
    const actions = (await prisma.managementAction.findMany({ where: { OR: customers.map((c) => ({ findingKey: { contains: c } })) }, select: { id: true } })).map((a) => a.id);
    await prisma.managementActionEvent.deleteMany({ where: { managementActionId: { in: actions } } });
    await prisma.auditEvent.deleteMany({ where: { actorId: ids.admin } });
    await prisma.managementAction.deleteMany({ where: { id: { in: actions } } });
    await prisma.unfulfilledDemand.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { order: { customerId: { in: customers } } } });
    await prisma.orderLine.deleteMany({ where: { order: { customerId: { in: customers } } } });
    await prisma.customerOrder.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoice: { importBatchId: ids.batch } } });
    await prisma.sapInvoice.deleteMany({ where: { importBatchId: ids.batch } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.customer.deleteMany({ where: { id: { in: customers } } });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  it("counts proven, live invoices of one currency and accepted orders only", async () => {
    const { getBusinessOutlook } = await import("@/lib/outlook/queries");
    const d = await getBusinessOutlook("USD");
    expect(d.sales.weeks).toHaveLength(18);
    expect(d.sales.weeks.map((w) => w.amount).slice(-6)).toEqual([400, 300, 300, 300, 300, 300]);
    expect(d.sales).toMatchObject({ notProven: 1, lastInvoice: "2041-05-07" });
    expect(d.sales.forecast).toMatchObject({ ok: true, points: expect.arrayContaining([expect.objectContaining({ expected: 300 })]) });
    expect(d.products).toHaveLength(1);
    expect(d.products[0]).toMatchObject({ lastWeek: 200, unit: "KG", price: 2 });
    expect(d.products[0]!.expectedMissing!).toBeGreaterThan(40);
    expect(d.dependence!.top[0]).toMatchObject({ customerId: ids.big });
    const parts = Object.values(d.change!.parts).reduce((s, v) => s + v, 0);
    expect(parts).toBeCloseTo(d.change!.change, 2);
  });

  it("keeps the other currency apart and gives no USD advice from it", async () => {
    const { getBusinessOutlook } = await import("@/lib/outlook/queries");
    const d = await getBusinessOutlook("ZWG");
    expect(d.sales.weeks.map((w) => w.amount)).toEqual([7000]);
    expect(d.trips).toBeNull();
    expect(d.intelligence.findings).toEqual([]);
  });

  it("names the customer who stopped, shows it in the Action Centre, and records who acts on it", async () => {
    const { getOutlookIntelligence } = await import("@/lib/outlook/queries");
    const { performManagementAction } = await import("@/lib/management-intelligence/actions");
    const { getAllIntelligence } = await import("@/lib/management-intelligence/queries");
    const { prisma } = await import("@/lib/prisma");
    const findings = (await getOutlookIntelligence()).findings;
    expect(findings.map((f) => f.key)).toEqual(expect.arrayContaining([`customer-attention:${ids.small}`, "one-customer-share", `buy-more:${TAG}TOM|KG`]));
    expect(findings.every((f) => f.basis)).toBe(true);
    expect((await getAllIntelligence()).findings.map((f) => f.key)).toContain(`customer-attention:${ids.small}`);

    const request = { reportId: "business-outlook", findingKey: `customer-attention:${ids.small}`, operation: "ACKNOWLEDGE" as const };
    expect(await performManagementAction(request, ids.admin)).toMatchObject({ ok: true, action: { status: "ACKNOWLEDGED", reportId: "business-outlook" } });
    expect(await prisma.auditEvent.count({ where: { actorId: ids.admin, action: "MANAGEMENT_ACTION_ACKNOWLEDGED" } })).toBe(1);
    expect(await performManagementAction({ ...request, findingKey: "customer-attention:invented" }, ids.admin)).toMatchObject({ ok: false, status: 404 });
  });

  it("forecasts nothing when the invoices stopped weeks ago", async () => {
    const { getBusinessOutlook } = await import("@/lib/outlook/queries");
    const d = await getBusinessOutlook("USD", new Date("2041-06-12T08:00:00Z"));
    expect(d.sales.forecast.ok).toBe(false);
    expect(d.staleInvoices).toContain("7 May 2041");
    expect(d.customers).toEqual([]);
    expect(d.intelligence.findings.some((f) => f.key.startsWith("buy-more") || f.key.startsWith("customer-attention") || f.key === "sales-falling")).toBe(false);
  });
});
