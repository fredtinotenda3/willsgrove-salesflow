import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 92 on the database: the Director page, its lists and its Excel file show the figures of the reports that own them. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M92T${Date.now().toString(36).toUpperCase()}`;
// A quiet month, so whole-business totals are this test's own.
const FROM = "2024-03-01";
const TO = "2024-03-31";

describe.skipIf(!RUN)("M92 Director page on the database", () => {
  const ids = { user: "", customer: "", product: "", order: "", trip: "", batch: "" };
  const at = (s: string) => new Date(s);
  const db = async () => (await import("@/lib/prisma")).prisma;

  /** 10 KG at 2.00, purchase cost 1.20. */
  async function order(x: { orderDate: string | null; created: string; currency?: string; source?: "MANUAL" | "SAP_INVOICE"; compared?: boolean; short?: number; status?: "READY_TO_INVOICE" | "CANCELLED" }) {
    const prisma = await db();
    const { generateOrderReference } = await import("@/lib/orders");
    const o = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerId: ids.customer, createdById: ids.user, source: x.source ?? "MANUAL", status: x.status ?? "READY_TO_INVOICE", currency: x.currency ?? "USD", isDemo: false,
        orderDate: x.orderDate ? at(`${x.orderDate}T00:00:00Z`) : null, createdAt: at(x.created), receivedAt: at(x.created),
        comparedAt: x.compared === false ? null : at("2024-04-02T08:00:00Z"), comparedById: x.compared === false ? null : ids.user,
        lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} apples`, productId: ids.product, requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2.00", unitCost: "1.20", unitCostSource: "ENTERED" }] },
      },
      select: { id: true, reference: true, lines: { select: { id: true } } },
    });
    if (x.short) {
      const d = await prisma.orderLineInvoiceDifference.create({ data: { orderId: o.id, orderLineId: o.lines[0]!.id, reason: "NOT_AVAILABLE_AT_INVOICING", invoicedQuantity: String(10 - x.short), createdById: ids.user }, select: { id: true } });
      await prisma.unfulfilledDemand.create({ data: { invoiceDifferenceId: d.id, orderId: o.id, orderLineId: o.lines[0]!.id, customerId: ids.customer, source: "INVOICE_COMPARISON", productDescriptionSnapshot: "apples", requestedQuantity: "10", foundQuantity: String(10 - x.short), unavailableQuantity: String(x.short), confirmedLostQuantity: String(x.short), outstandingQuantity: "0", status: "CONFIRMED_LOST" } });
    }
    return { ...o, lineId: o.lines[0]!.id };
  }
  async function deliver(o: { id: string; lineId: string }, rejected: number, thrown: number | null, tripId?: string) {
    const prisma = await db();
    const dispatch = await prisma.dispatchRecord.create({ data: { orderId: o.id, tripId, status: "DELIVERED", departedAt: at("2024-03-12T06:00:00Z"), createdById: ids.user, lines: { create: [{ orderLineId: o.lineId, dispatchedQuantity: "10" }] } }, select: { id: true, lines: { select: { id: true } } } });
    await prisma.deliveryRecord.create({ data: { dispatchRecordId: dispatch.id, recordedById: ids.user, recordedAt: at("2024-03-12T12:00:00Z"), outcome: "PARTIALLY_REJECTED", recipientName: "Shop", lines: { create: [{ dispatchLineId: dispatch.lines[0]!.id, acceptedQuantity: String(10 - rejected), rejectedQuantity: String(rejected), rejectionReason: "QUALITY", ...(thrown === null ? {} : { writtenOffQuantity: String(thrown), dispositionRecordedAt: at("2024-03-13T08:00:00Z"), dispositionRecordedById: ids.user }) }] } } });
  }

  beforeAll(async () => {
    const prisma = await db();
    ids.user = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}-P`, itemName: `${TAG} apples`, unitOfMeasure: "KG" }, select: { id: true } })).id;
    // Ordered 10 March, typed in on 5 April, 4 KG short.
    const late = await order({ orderDate: "2024-03-10", created: "2024-04-05T08:00:00Z", short: 4 });
    ids.order = late.id;
    const vehicle = await prisma.vehicle.create({ data: { registrationNumber: TAG, createdById: ids.user }, select: { id: true } });
    const crew = await Promise.all((["DRIVER", "DRIVER_ASSISTANT"] as const).map((role) => prisma.personnel.create({ data: { name: `${TAG} ${role}`, role, createdById: ids.user }, select: { id: true } })));
    // Hire of the truck is a trip cost; a standard running cost is not money spent on this trip.
    const cost = (category: "VEHICLE_HIRE" | "VEHICLE_RUNNING", amount: string) => ({ category, basis: category === "VEHICLE_HIRE" ? ("ACTUAL" as const) : ("STANDARD" as const), currency: "USD", amount, enteredById: ids.user });
    ids.trip = (await prisma.trip.create({ data: { reference: `TRP-${TAG}`, vehicleId: vehicle.id, driverId: crew[0]!.id, assistantId: crew[1]!.id, createdById: ids.user, status: "COMPLETED", departedAt: at("2024-03-12T06:00:00Z"), costLines: { create: [cost("VEHICLE_HIRE", "5"), cost("VEHICLE_RUNNING", "3")] } }, select: { id: true } })).id;
    await deliver(late, 5, 3, ids.trip);
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.user, columnMapping: {}, totalRows: 1, importedInvoiceCount: 1, importedLineCount: 1, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
    const invoice = (n: string, x: object) => prisma.sapInvoice.create({ data: { importBatchId: ids.batch, sapDocNum: `${TAG}${n}`, rawSourceData: {}, source: "DOCUMENT_UPLOAD", currencyCode: "USD", invoiceDate: at("2024-03-20T00:00:00Z"), subtotal: "20", taxTotal: "3", total: "23", ...x } });
    await invoice("1", {});
    await invoice("2", { isCancelledOrReversed: true });
    await invoice("3", { source: "SALESFLOW_RECORD" });
    await invoice("4", { currencyCode: "ZWG" });
    // No order date: 00:30 on 1 March in Harare is still 28 February in UTC.
    const night = await order({ orderDate: null, created: "2024-02-29T22:30:00Z" });
    await deliver(night, 2, null);
    await order({ orderDate: "2024-03-15", created: "2024-03-15T08:00:00Z", compared: false });
    // None of these is a dollar of March demand.
    await order({ orderDate: "2024-04-01", created: "2024-03-20T08:00:00Z", short: 10 });
    await order({ orderDate: "2024-03-10", created: "2024-03-10T08:00:00Z", currency: "ZWG", short: 10 });
    await order({ orderDate: "2024-03-10", created: "2024-03-10T08:00:00Z", source: "SAP_INVOICE" });
    await order({ orderDate: "2024-03-10", created: "2024-03-10T08:00:00Z", status: "CANCELLED" });
  });
  afterAll(async () => {
    const prisma = await db();
    const where = { customerId: ids.customer };
    await prisma.deliveryRecord.deleteMany({ where: { dispatchRecord: { order: where } } });
    await prisma.dispatchRecord.deleteMany({ where: { order: where } });
    await prisma.unfulfilledDemand.deleteMany({ where });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { order: where } });
    await prisma.orderLine.deleteMany({ where: { order: where } });
    await prisma.invoiceClaim.deleteMany({ where });
    await prisma.sapInvoice.deleteMany({ where: { importBatchId: ids.batch } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.tripCostLine.deleteMany({ where: { tripId: ids.trip } });
    await prisma.trip.deleteMany({ where: { id: ids.trip } });
    await prisma.personnel.deleteMany({ where: { createdById: ids.user } });
    await prisma.vehicle.deleteMany({ where: { createdById: ids.user } });
    await prisma.customerOrder.deleteMany({ where });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.user } });
  });

  const NOW = at("2024-04-10T10:00:00Z");
  const overview = async (costs: boolean) => (await import("@/lib/director/overview")).directorOverview("month", FROM, NOW, costs);

  it("shows the figures of the reports that own them", async () => {
    const { getOrderVsInvoiceTrend } = await import("@/lib/reporting/order-vs-invoice");
    const { getShortageReport } = await import("@/lib/lost-sales/shortage-report-queries");
    const { getProfitabilityReport, resolveProfitPeriod } = await import("@/lib/profitability/report");
    const r = await overview(true);
    expect(r.failed).toEqual([]);
    expect([r.period.dateFrom, r.period.dateTo]).toEqual([FROM, TO]);
    const value = (key: string) => [...r.figures.period, ...r.figures.position].find((x) => x.key === key)!.value;
    const trend = await getOrderVsInvoiceTrend({ dateFrom: FROM, dateTo: TO, period: "month", currency: "USD" });
    const shortage = await getShortageReport({ from: FROM, to: TO, currency: "USD", customerId: null, productId: null, period: "month" });
    const profit = await getProfitabilityReport(resolveProfitPeriod(FROM, TO, NOW));
    expect(value("ordered")).toBe(`$${trend.totals.ordered.toFixed(2)}`);
    // One proven invoice of 20.00: not the reversed one, our own record or the one in ZWG.
    expect(value("invoiced")).toBe("$20.00");
    expect(r.sales!.totals.lost).toBe(shortage.totals.lost);
    expect(r.trips!.known.reduce((s, t) => s + t.amount, 0)).toBeCloseTo(Number(profit.contribution.contribution), 2);
    expect(r.otherCurrencyOrders).toBe(1);
  });

  it("keeps costs and contribution from a reader without the price permission", async () => {
    const r = await overview(false);
    expect(r.trips).toBeNull();
    expect(r.figures.period.map((f) => f.key)).toEqual(["ordered", "invoiced", "supplied"]);
    expect(r.problems.some((p) => p.key === "trips" || p.key === "unknown")).toBe(false);
  });

  it("Order against invoice shows the same orders, day by day, and the same totals (M94)", async () => {
    const { getOrderReport } = await import("@/lib/insights/report");
    const { getShortageReport } = await import("@/lib/lost-sales/shortage-report-queries");
    const f = { from: FROM, to: TO, currency: "USD" as const, customerId: null, productId: null };
    const [r, page, shortage] = [await overview(false), await getOrderReport(f), await getShortageReport({ ...f, period: "day" })];
    expect(page.sales.points).toEqual(r.sales!.points);
    expect(page.sales.totals).toEqual(r.sales!.totals);
    expect([page.totals.lost, page.totals.supplied]).toEqual([shortage.totals.lost, 100 - shortage.totals.lostPercent!]);
    const withOrders = page.sales.points.filter((x) => x.orders > 0);
    expect(withOrders.length).toBeGreaterThan(1);
    // The orders behind a bar are the orders of that day.
    for (const p of withOrders) {
      const day = await getOrderReport({ ...f, from: p.bucket, to: p.bucket });
      expect([day.orders.length, day.totals.ordered, day.totals.invoiced, day.totals.lost]).toEqual([p.orders, p.ordered, p.invoiced, p.lost]);
    }
  });

  it("counts waiting orders as the Orders page does, step by step", async () => {
    const { waitingOrders } = await import("@/lib/director/waiting");
    const { getOrderStageCounts } = await import("@/lib/order-queries");
    const { waitingByStep } = await import("@/lib/director/overview-core");
    const [w, c] = await Promise.all([waitingOrders(NOW), getOrderStageCounts()]);
    expect(waitingByStep(w.orders).rows.map((x) => x.count)).toEqual([c.received, c.awaitingComparison, c.readyToDispatch, c.dispatched]);
    expect(new Set(w.orders.map((o) => o.id)).size).toBe(w.orders.length);
  });

  it("writes the same figures to Excel, money as numbers, no trips for a reader without costs", async () => {
    const { overviewWorkbook } = await import("@/lib/director/overview-xlsx");
    const ExcelJS = (await import("exceljs")).default;
    const open = async (costs: boolean) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await overviewWorkbook(await overview(costs))) as never); return wb; };
    const full = await open(true);
    const days = full.getWorksheet("Orders by day")!;
    let ordered = 0;
    days.eachRow((row, i) => { if (i > 1) ordered += row.getCell(3).value as number; });
    expect(ordered).toBeCloseTo((await overview(true)).sales!.totals.ordered, 2);
    expect(full.getWorksheet("Trips")).toBeDefined();
    expect((await open(false)).getWorksheet("Trips")).toBeUndefined();
  });

  it("the totals check agrees with the records", async () => {
    const { checkReportTotals } = await import("@/lib/reporting/check-totals");
    expect((await checkReportTotals(FROM, TO, NOW)).checks.filter((c) => !c.same)).toEqual([]);
  });
});
