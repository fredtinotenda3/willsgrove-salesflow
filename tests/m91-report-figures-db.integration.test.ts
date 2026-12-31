import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 91 on the database: one date, one definition and one currency per figure. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M91T${Date.now().toString(36).toUpperCase()}`;
// A quiet month, so whole-business totals are this test's own.
const FROM = "2025-03-01";
const TO = "2025-03-31";

describe.skipIf(!RUN)("M91 report figures on the database", () => {
  const ids = { user: "", customer: "", product: "", order: "", trip: "", batch: "" };
  const at = (s: string) => new Date(s);
  const db = async () => (await import("@/lib/prisma")).prisma;
  const filters = async (extra: Record<string, string> = {}) => {
    const { parseReportFilters } = await import("@/lib/reporting/filters");
    const r = parseReportFilters(new URLSearchParams({ dateFrom: FROM, dateTo: TO, ...extra }));
    if (!r.ok) throw new Error(r.message);
    return r.filters;
  };

  /** 10 KG at 2.00, purchase cost 1.20. */
  async function order(x: { orderDate: string | null; created: string; currency?: string; source?: "MANUAL" | "SAP_INVOICE"; compared?: boolean; short?: number; status?: "READY_TO_INVOICE" | "CANCELLED" }) {
    const prisma = await db();
    const { generateOrderReference } = await import("@/lib/orders");
    const o = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerId: ids.customer, createdById: ids.user, source: x.source ?? "MANUAL", status: x.status ?? "READY_TO_INVOICE", currency: x.currency ?? "USD", isDemo: false,
        orderDate: x.orderDate ? at(`${x.orderDate}T00:00:00Z`) : null, createdAt: at(x.created), receivedAt: at(x.created),
        comparedAt: x.compared === false ? null : at("2025-04-02T08:00:00Z"), comparedById: x.compared === false ? null : ids.user,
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
    const dispatch = await prisma.dispatchRecord.create({ data: { orderId: o.id, tripId, status: "DELIVERED", departedAt: at("2025-03-12T06:00:00Z"), createdById: ids.user, lines: { create: [{ orderLineId: o.lineId, dispatchedQuantity: "10" }] } }, select: { id: true, lines: { select: { id: true } } } });
    await prisma.deliveryRecord.create({ data: { dispatchRecordId: dispatch.id, recordedById: ids.user, recordedAt: at("2025-03-12T12:00:00Z"), outcome: "PARTIALLY_REJECTED", recipientName: "Shop", lines: { create: [{ dispatchLineId: dispatch.lines[0]!.id, acceptedQuantity: String(10 - rejected), rejectedQuantity: String(rejected), rejectionReason: "QUALITY", ...(thrown === null ? {} : { writtenOffQuantity: String(thrown), dispositionRecordedAt: at("2025-03-13T08:00:00Z"), dispositionRecordedById: ids.user }) }] } } });
  }

  beforeAll(async () => {
    const prisma = await db();
    ids.user = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}-P`, itemName: `${TAG} apples`, unitOfMeasure: "KG" }, select: { id: true } })).id;
    // Ordered 10 March, typed in on 5 April, 4 KG short.
    const late = await order({ orderDate: "2025-03-10", created: "2025-04-05T08:00:00Z", short: 4 });
    ids.order = late.id;
    const vehicle = await prisma.vehicle.create({ data: { registrationNumber: TAG, createdById: ids.user }, select: { id: true } });
    const crew = await Promise.all((["DRIVER", "DRIVER_ASSISTANT"] as const).map((role) => prisma.personnel.create({ data: { name: `${TAG} ${role}`, role, createdById: ids.user }, select: { id: true } })));
    // Hire of the truck is a trip cost; a standard running cost is not money spent on this trip.
    const cost = (category: "VEHICLE_HIRE" | "VEHICLE_RUNNING", amount: string) => ({ category, basis: category === "VEHICLE_HIRE" ? ("ACTUAL" as const) : ("STANDARD" as const), currency: "USD", amount, enteredById: ids.user });
    ids.trip = (await prisma.trip.create({ data: { reference: `TRP-${TAG}`, vehicleId: vehicle.id, driverId: crew[0]!.id, assistantId: crew[1]!.id, createdById: ids.user, status: "COMPLETED", departedAt: at("2025-03-12T06:00:00Z"), costLines: { create: [cost("VEHICLE_HIRE", "5"), cost("VEHICLE_RUNNING", "3")] } }, select: { id: true } })).id;
    await deliver(late, 5, 3, ids.trip);
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.user, columnMapping: {}, totalRows: 1, importedInvoiceCount: 1, importedLineCount: 1, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
    const invoice = (n: string, x: object) => prisma.sapInvoice.create({ data: { importBatchId: ids.batch, sapDocNum: `${TAG}${n}`, rawSourceData: {}, source: "DOCUMENT_UPLOAD", currencyCode: "USD", invoiceDate: at("2025-03-20T00:00:00Z"), subtotal: "20", taxTotal: "3", total: "23", ...x } });
    await invoice("1", {});
    await invoice("2", { isCancelledOrReversed: true });
    await invoice("3", { source: "SALESFLOW_RECORD" });
    await invoice("4", { currencyCode: "ZWG" });
    // No order date: 00:30 on 1 March in Harare is still 28 February in UTC.
    const night = await order({ orderDate: null, created: "2025-02-28T22:30:00Z" });
    await deliver(night, 2, null);
    await order({ orderDate: "2025-03-15", created: "2025-03-15T08:00:00Z", compared: false });
    // None of these is a dollar of March demand.
    await order({ orderDate: "2025-04-01", created: "2025-03-20T08:00:00Z", short: 10 });
    await order({ orderDate: "2025-03-10", created: "2025-03-10T08:00:00Z", currency: "ZWG", short: 10 });
    await order({ orderDate: "2025-03-10", created: "2025-03-10T08:00:00Z", source: "SAP_INVOICE" });
    await order({ orderDate: "2025-03-10", created: "2025-03-10T08:00:00Z", status: "CANCELLED" });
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

  it("puts an order on its order date in every report", async () => {
    const { getOrderVsInvoiceTrend } = await import("@/lib/reporting/order-vs-invoice");
    const { getSupplyShortfall } = await import("@/lib/reporting/supply-shortfall");
    const { topCustomers } = await import("@/lib/director/graphs");
    const { getSalesPipelineReport } = await import("@/lib/reporting/sales-pipeline");
    const trend = await getOrderVsInvoiceTrend({ dateFrom: FROM, dateTo: TO, period: "day", currency: "USD" });
    expect(trend.points.filter((p) => p.orders > 0).map((p) => [p.bucket, p.orders, p.ordered])).toEqual([["2025-03-01", 1, 20], ["2025-03-10", 1, 20], ["2025-03-15", 1, 20]]);
    const usd = (await getSupplyShortfall({ dateFrom: FROM, dateTo: TO })).rows.filter((r) => r.currency === "USD");
    expect(usd.reduce((s, r) => s + r.orderedValue, 0)).toBe(60);
    expect((await topCustomers(FROM, TO)).map((c) => [c.orders, c.value])).toEqual([[3, 60]]);
    const { funnel } = await getSalesPipelineReport(await filters());
    // Four: the ZWG order is an order too. The copy of an invoice and the cancelled one are not.
    expect([funnel.ordersReceived, funnel.ordersCompared, funnel.ordersDelivered, funnel.ordersCancelled, funnel.linesNotSupplied]).toEqual([4, 3, 2, 1, 2]);
    expect(funnel.ordersComparedRatePercent).toBe(75);
  });

  it("shows one lost sales total everywhere, and never adds ZWG to dollars", async () => {
    const { getShortageReport } = await import("@/lib/lost-sales/shortage-report-queries");
    const { getFinancialExposureReport } = await import("@/lib/reporting/financial-exposure");
    const { getDecisionDashboard } = await import("@/lib/reporting/decision-dashboard");
    const page = await getShortageReport({ from: FROM, to: TO, currency: "USD", customerId: null, productId: null, period: "day" });
    expect(page.totals.lost).toBe(8);
    const exposure = await getFinancialExposureReport(await filters());
    expect(exposure.lostSalesBySource.sourceB.byCurrency.map((c) => [c.currencyCode, c.estimatedValue])).toEqual([["USD", "8.00"], ["ZWG", "20.00"]]);
    const card = (await getDecisionDashboard(ids.user, "ADMINISTRATOR", await filters())).kpis.find((k) => k.id === "estimatedLostSalesValue")!;
    expect(card.currencyBreakdown?.map((b) => b.currencyCode)).toEqual(["USD", "ZWG"]);
    expect(card.value).toMatch(/8\.00 \+1 more$/);
    expect(card.drillDown.href).toBe(`/lost-sales/analytics?dateFrom=${FROM}&dateTo=${TO}`);
  });

  it("counts only thrown away goods as the loss, at purchase cost, and only for people who may see costs", async () => {
    const { getWriteOffs } = await import("@/lib/lost-sales/write-offs");
    const { getDecisionDashboard } = await import("@/lib/reporting/decision-dashboard");
    const range = { includeDemo: false, dateRange: { gte: at("2025-02-28T22:00:00Z"), lt: at("2025-03-31T22:00:00Z") } };
    // 7 KG came back, 3 KG thrown away at 1.20; the 2 KG nobody recorded is not guessed.
    expect(await getWriteOffs(range, true)).toEqual({ returnedLines: 2, notRecordedLines: 1, thrownAwayLines: 1, notValuedLines: 0, value: "3.60" });
    expect((await getWriteOffs(range, false)).value).toBeNull();
    const tile = async (role: string) => (await getDecisionDashboard(ids.user, role, await filters())).kpis.find((k) => k.id === "returnedGoodsLostSalesValue")!;
    expect((await tile("SALES_MANAGER")).value).toContain("3.60");
    expect((await tile("SALESPERSON")).value).not.toContain("3.60");
  });

  it("counts a claim as open until it is resolved, rejected or closed, and lists the same claims", async () => {
    const prisma = await db();
    const { listInvoiceClaims } = await import("@/lib/invoice-claims/queries");
    const { getOperationalDashboard } = await import("@/lib/reporting/operational-dashboard");
    const count = async () => (await getOperationalDashboard(ids.user, "ADMINISTRATOR", await filters())).snapshot.openInvoiceClaims;
    const before = await count();
    for (const status of ["OPEN", "APPROVED", "PARTIALLY_RESOLVED", "CLOSED"] as const)
      await prisma.invoiceClaim.create({ data: { claimReference: `${TAG}-${status}`, customerId: ids.customer, orderId: ids.order, status, category: "QUALITY_ISSUE", claimDate: at("2025-03-14T00:00:00Z"), description: "test", reportedById: ids.user } });
    expect((await count()) - before).toBe(3);
    const listed = await listInvoiceClaims({ status: "UNRESOLVED", customerId: ids.customer }, 1, 10);
    expect(listed.rows.map((c) => c.status).sort()).toEqual(["APPROVED", "OPEN", "PARTIALLY_RESOLVED"]);
  });

  it("has one contribution and one trip cost", async () => {
    const { getProfitabilityReport, resolveProfitPeriod } = await import("@/lib/profitability/report");
    const r = await getProfitabilityReport(resolveProfitPeriod(FROM, TO, new Date()));
    // 5 KG accepted at 2.00, less 6.00 purchase, 3.60 thrown away and 5.00 hire. The standard 3.00 is not in it.
    expect(r.contribution).toMatchObject({ sales: "10.00", purchase: "6.00", writeOff: "3.60", tripCost: "5.00", contribution: "-4.60", losing: 1, coveragePercent: 100, completeTrips: 1 });
    expect(r.results.trips.map((t) => [t.tripCost, t.contribution])).toEqual([[5, -4.6]]);
    // M93: every table and the Excel file show that same result.
    for (const rows of Object.values(r.results)) expect(rows.map((x) => [x.sales, x.purchase, x.thrown, x.tripCost, x.contribution])).toEqual([[10, 6, 3.6, 5, -4.6]]);
    expect(r.results.products[0]).toMatchObject({ unit: "KG", quantity: 5, sellsAt: 2, buysAt: 1.2 });
    expect([r.missing.products.length, r.missing.trips.length, r.invoiceDifferences.invoices]).toEqual([0, 0, 0]);
    const { profitabilitySheets } = await import("@/lib/profitability/sheets");
    const { reportWorkbook } = await import("@/lib/reporting/workbook");
    const wb = new (await import("exceljs")).default.Workbook();
    await wb.xlsx.load((await reportWorkbook(profitabilitySheets(r), new Date())) as never);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Summary", "Trips", "Routes", "Customers", "Products", "Orders", "Missing costs"]);
    expect(wb.getWorksheet("Orders")!.getRow(2).getCell(9).value).toBe(-4.6);
  });

  it("agrees with a separate count of the records, and says so when it does not", async () => {
    const { checkReportTotals } = await import("@/lib/reporting/check-totals");
    const r = await checkReportTotals(FROM, TO);
    expect(r.checks.map((c) => [c.figure, c.same])).toEqual(r.checks.map((c) => [c.figure, true]));
    expect(r.checks.slice(0, 4).map((c) => c.records)).toEqual([4, 60, 8, 20]);
    expect(r.checks.at(-1)).toMatchObject({ report: -4.6, records: -4.6 });
    expect(r.enteredLater).toBe(1);
  });
});
