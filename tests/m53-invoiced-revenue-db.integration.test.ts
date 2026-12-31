import { describe, it, expect, beforeAll, afterAll } from "vitest";

/**
 * Milestone 53 -- invoiced revenue on the database: revenue by basis and currency, what is never added, price
 * variance with the price list price, gross profit with completeness (and nothing at all without permission), the
 * export, lost-sales categories, and the Director's invoiced figure on the same basis.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 *
 * Everything is dated 29 February 2024 so no other data in the database falls in the period.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M53T${Date.now().toString(36).toUpperCase()}`;
const DAY = "2024-02-29";
const AT = new Date(`${DAY}T10:00:00+02:00`);

describe.skipIf(!RUN)("M53 invoiced revenue on the database", () => {
  const ids = { admin: "", customer: "", order: "", lines: [] as string[], products: [] as string[], batches: [] as string[], invoices: [] as string[], credit: "" };

  async function invoice(n: string, data: { source?: "CSV_IMPORT" | "SALESFLOW_RECORD" | "DOCUMENT_UPLOAD"; currency?: string; subtotal?: string | null; taxTotal?: string | null; total?: string | null; cancelled?: boolean; lines: { line: number | null; qty: string; lineTotal: string; unit?: string; netAmount?: string }[] }) {
    const { prisma } = await import("@/lib/prisma");
    const batch = await prisma.sapInvoiceImportBatch.create({
      data: { originalFileName: `${TAG}.csv`, uploadedById: ids.admin, columnMapping: {}, totalRows: data.lines.length, importedInvoiceCount: 1, importedLineCount: data.lines.length, duplicateRowCount: 0, invalidRowCount: 0 },
      select: { id: true },
    });
    ids.batches.push(batch.id);
    const codes = [`${TAG}A`, `${TAG}B`, `${TAG}C`];
    const inv = await prisma.sapInvoice.create({
      data: {
        importBatchId: batch.id,
        sapDocNum: `${TAG}-${n}`,
        source: data.source ?? "CSV_IMPORT",
        customerSapCode: `${TAG}-C`,
        customerName: `${TAG} Shop`,
        matchedCustomerId: ids.customer,
        invoiceDate: new Date(`${DAY}T00:00:00Z`),
        currencyCode: data.currency ?? "USD",
        subtotal: data.subtotal === undefined ? null : data.subtotal,
        taxTotal: data.taxTotal === undefined ? null : data.taxTotal,
        total: data.total === undefined ? null : data.total,
        isCancelledOrReversed: data.cancelled ?? false,
        rawSourceData: {},
        lines: {
          create: data.lines.map((l, i) => ({
            lineNumber: i + 1,
            sapItemCode: l.line === null ? `${TAG}X` : codes[l.line],
            sapItemDescription: l.line === null ? "Extra" : `${TAG} item ${l.line}`,
            quantityInvoiced: l.qty,
            unitOfMeasure: l.unit ?? (l.line === 2 ? "EA" : "KG"),
            lineTotal: l.lineTotal,
            netAmount: l.netAmount ?? null,
            rawSourceData: {},
            matchedOrderId: l.line === null ? null : ids.order,
            matchedOrderLineId: l.line === null ? null : ids.lines[l.line]!,
            matchStatus: l.line === null ? "UNMATCHED" : "AUTO_MATCHED",
          })),
        },
      },
      select: { id: true },
    });
    ids.invoices.push(inv.id);
    return inv.id;
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shop`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    for (const k of ["A", "B", "C"]) ids.products.push((await prisma.product.create({ data: { sapItemCode: `${TAG}${k}`, itemName: `${TAG} item ${k}` }, select: { id: true } })).id);
    // B has a buying cost in effect on the invoice date; C has none anywhere.
    await prisma.productCost.create({ data: { productId: ids.products[1]!, currency: "USD", unitCost: "2.0000", unitOfMeasure: "KG", effectiveFrom: new Date("2024-01-01T00:00:00Z"), source: "MANUAL", enteredById: ids.admin } });
    // The customer's own price for A (the price list price shown beside the variance).
    await prisma.customerProductPrice.create({ data: { customerId: ids.customer, productId: ids.products[0]!, currencyCode: "USD", unitPrice: "1.9000" } });
    const order = await prisma.customerOrder.create({
      data: { orderDate: new Date(`${DAY}T00:00:00Z`),
        reference: generateOrderReference(),
        customerPoReference: `PO-${TAG}`,
        customerId: ids.customer,
        createdById: ids.admin,
        source: "MANUAL",
        status: "RECEIVED",
        currency: "USD",
        lines: {
          create: [
            { lineNumber: 1, originalProductDescription: "A", productId: ids.products[0], requestedQuantity: "10", requestedUnitCode: "KG", approvedUnitPrice: "2.00", unitCost: "1.2000", unitCostSource: "BUYING_COST" },
            { lineNumber: 2, originalProductDescription: "B", productId: ids.products[1], requestedQuantity: "5", requestedUnitCode: "KG", approvedUnitPrice: "3.00" },
            { lineNumber: 3, originalProductDescription: "C", productId: ids.products[2], requestedQuantity: "4", requestedUnitCode: "EA", approvedUnitPrice: "1.50" },
          ],
        },
      },
      select: { id: true, lines: { orderBy: { lineNumber: "asc" }, select: { id: true } } },
    });
    ids.order = order.id;
    ids.lines = order.lines.map((l) => l.id);
    // Real picking: A and B in full, C 2 of 4 (the shortage is created by authorisation, as in production).
    const { startPickingSession } = await import("@/lib/picking/start-picking");
    const { recordPickedLine } = await import("@/lib/picking/record-picked-line");
    const { completePickingSession } = await import("@/lib/picking/complete-picking");
    const { authorizePickingSession } = await import("@/lib/picking/authorize-picking");
    const session = await startPickingSession(order.id, ids.admin);
    if (!session.ok) throw new Error(session.message);
    for (const [i, found, short] of [[0, "10.0000", "0.0000"], [1, "5.0000", "0.0000"], [2, "2.0000", "2.0000"]] as const) await recordPickedLine(session.session.id, ids.lines[i]!, found, short, undefined, ids.admin);
    const done = await completePickingSession(session.session.id, ids.admin);
    if (!done.ok) throw new Error(done.message);
    const auth = await authorizePickingSession(session.session.id, ids.admin);
    if (!auth.ok) throw new Error(auth.message);

    // 1. SAP import, lines add up to the pre-VAT sub total: actual. A at 1.80 (below 2.00), B and C at the order price.
    await invoice("1", { subtotal: "36.00", taxTotal: "5.40", total: "41.40", lines: [{ line: 0, qty: "10", lineTotal: "18.00" }, { line: 1, qty: "5", lineTotal: "15.00" }, { line: 2, qty: "2", lineTotal: "3.00" }] });
    // 2. SAP import with no VAT figure: not added.
    await invoice("2", { total: "50.00", lines: [{ line: null, qty: "1", lineTotal: "50.00" }] });
    // 3. Typed in SalesFlow: not added.
    await invoice("3", { source: "SALESFLOW_RECORD", subtotal: "20.00", taxTotal: "0.00", total: "20.00", lines: [{ line: 1, qty: "0", lineTotal: "20.00" }] });
    // 4. Cancelled in SAP: not counted.
    await invoice("4", { subtotal: "99.00", taxTotal: "0.00", total: "99.00", cancelled: true, lines: [{ line: null, qty: "1", lineTotal: "99.00" }] });
    // 5. Another currency: kept apart.
    await invoice("5", { currency: "ZWG", subtotal: "400.00", taxTotal: "60.00", total: "460.00", lines: [{ line: null, qty: "1", lineTotal: "400.00" }] });
    ids.credit = (await prisma.creditNote.create({ data: { sapCreditNoteDocNum: `${TAG}-CN`, creditNoteDate: new Date(`${DAY}T00:00:00Z`), currencyCode: "USD", amount: "5.00", recordedById: ids.admin, sapInvoiceId: ids.invoices[0]! }, select: { id: true } })).id;

    // Lost sales: C short by 2 at picking (customer will not take it); invoicing reasons on A and B.
    const shortage = await prisma.unfulfilledDemand.updateMany({
      where: { orderLineId: ids.lines[2]!, status: { not: "SUPERSEDED" } },
      data: { status: "CONFIRMED_LOST", confirmedLostQuantity: "2", outstandingQuantity: "0", cancelledQuantity: "0", substitutedQuantity: "0", createdAt: AT },
    });
    if (shortage.count !== 1) throw new Error(`expected one shortage for line C, found ${shortage.count}`);
    await prisma.orderLineInvoiceDifference.createMany({
      data: [
        { orderId: ids.order, orderLineId: ids.lines[0]!, reason: "CUSTOMER_REDUCED_AT_INVOICING", pickedQuantity: "12", invoicedQuantity: "10", createdById: ids.admin, createdAt: AT },
        { orderId: ids.order, orderLineId: ids.lines[1]!, reason: "NOT_AVAILABLE_AT_INVOICING", pickedQuantity: "6", invoicedQuantity: "5", createdById: ids.admin, createdAt: AT },
      ],
    });
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    await prisma.auditEvent.deleteMany({ where: { actorId: ids.admin } });
    await prisma.creditNote.deleteMany({ where: { id: ids.credit } });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: { orderId: ids.order } });
    await prisma.lostSaleRecord.deleteMany({ where: { unfulfilledDemand: { orderId: ids.order } } });
    await prisma.unfulfilledDemand.deleteMany({ where: { orderId: ids.order } });
    const sessions = await prisma.pickingSession.findMany({ where: { orderId: ids.order }, select: { id: true } });
    await prisma.pickingLine.deleteMany({ where: { pickingSessionId: { in: sessions.map((x) => x.id) } } });
    await prisma.pickingSession.deleteMany({ where: { orderId: ids.order } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: ids.order } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: ids.invoices } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: ids.invoices } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: ids.batches } } });
    await prisma.orderLine.deleteMany({ where: { orderId: ids.order } });
    await prisma.customerOrder.deleteMany({ where: { id: ids.order } });
    await prisma.customerProductPrice.deleteMany({ where: { customerId: ids.customer } });
    await prisma.productCost.deleteMany({ where: { productId: { in: ids.products } } });
    await prisma.product.deleteMany({ where: { id: { in: ids.products } } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  const report = async (canSeeCosts: boolean, withLines = false) => {
    const { getInvoicedRevenueReport } = await import("@/lib/invoiced-revenue/report");
    return getInvoicedRevenueReport({ from: DAY, to: DAY, canSeeCosts, withLines });
  };

  it("counts only actual SAP revenue, net of VAT, and shows everything else beside it per currency", async () => {
    const r = await report(true);
    expect(r.basisCounts).toEqual({ ACTUAL: 2, UNCONFIRMED: 1, RECORDED: 1 });
    expect(r.revenue).toEqual([
      {
        currency: "USD",
        actual: { invoices: 1, net: "36.00", vat: "5.40", gross: "41.40", verifiedUploads: 0, sapImports: 1 },
        unconfirmed: { invoices: 1, value: "50.00" },
        recorded: { invoices: 1, value: "20.00" },
        creditNotes: { count: 1, amount: "5.00" },
        cancelled: 1,
      },
      {
        currency: "ZWG",
        actual: { invoices: 1, net: "400.00", vat: "60.00", gross: "460.00", verifiedUploads: 0, sapImports: 1 },
        unconfirmed: { invoices: 0, value: "0.00" },
        recorded: { invoices: 0, value: "0.00" },
        creditNotes: { count: 0, amount: "0.00" },
        cancelled: 0,
      },
    ]);
    expect(r.customers.filter((c) => c.currency === "USD")).toEqual([{ currency: "USD", customer: `${TAG} Shop`, customerId: ids.customer, invoices: 1, net: "36.00" }]);
  });

  it("compares invoiced prices with the order, and shows the price list price in effect on the invoice date", async () => {
    const r = await report(true);
    const usd = r.variance.summary.find((s) => s.currency === "USD")!;
    expect(usd).toMatchObject({ compared: 3, same: 2, below: { lines: 1, value: "-2.00" }, above: { lines: 0, value: "0.00" } });
    expect(r.variance.rows).toHaveLength(1);
    expect(r.variance.rows[0]).toMatchObject({ code: `${TAG}A`, priceListPrice: "1.9000", comparison: { invoicedUnitPrice: "1.8000", orderUnitPrice: "2.0000", value: "-2.00", direction: "BELOW" } });
  });

  it("gross profit uses the cost frozen on the order, else the buying cost on the invoice date, and never counts a missing cost as zero", async () => {
    const r = await report(true);
    expect(r.profit!.find((p) => p.currency === "USD")).toMatchObject({
      lines: 3,
      costedLines: 2,
      complete: false,
      revenueCosted: "33.00",
      cost: "22.00",
      grossProfit: "11.00",
      revenueUncosted: "3.00",
      frozenOnOrder: 1,
      fromBuyingCosts: 1,
      invoicesWithoutLineValues: 0,
    });
  });

  it("does not compute costs at all without the prices permission, in the report or the export", async () => {
    const r = await report(false, true);
    expect(r.profit).toBeNull();
    const mine = r.lines!.filter((l) => l.customer === `${TAG} Shop`);
    expect(mine.length).toBeGreaterThanOrEqual(3);
    expect(mine.every((l) => l.unitCost === null && l.cost === null && l.grossProfit === null)).toBe(true);
    const withCosts = (await report(true, true)).lines!.find((l) => l.code === `${TAG}A`)!;
    expect(withCosts).toMatchObject({ unitCost: "1.2000", cost: "12.00", grossProfit: "6.00", priceCheck: "below order price" });
  });

  it("puts lost sales and the other shortfalls in their own categories, valued at the invoiced price where known", async () => {
    const r = await report(true);
    const usd = r.lost.buckets.filter((b) => b.currency === "USD");
    expect(usd).toEqual([
      { category: "LOST_AT_PICKING", currency: "USD", lines: 1, value: "3.00", unpricedLines: 0, atInvoicedPrice: 1, atOrderPrice: 0 },
      { category: "LOST_AT_INVOICING", currency: "USD", lines: 1, value: "3.00", unpricedLines: 0, atInvoicedPrice: 1, atOrderPrice: 0 },
      { category: "CUSTOMER_CANCELLED", currency: "USD", lines: 1, value: "3.60", unpricedLines: 0, atInvoicedPrice: 1, atOrderPrice: 0 },
    ]);
  });

  it("the Director adds the same net figure, and names what it leaves out", async () => {
    const { windowFacts } = await import("@/lib/director/day-facts");
    const f = await windowFacts({ from: new Date(`${DAY}T00:00:00+02:00`), to: new Date(`2024-03-01T00:00:00+02:00`), label: "29 Feb 2024" }, false);
    expect(f.invoiced).toMatchObject({ usdCount: 1, usdTotal: "36.00", usdNotAdded: 2, otherCurrency: 1 });
    const row = (n: string) => f.invoiced.rows.find((x) => x.invoiceNumber === `${TAG}-${n}`)!;
    expect(row("1")).toMatchObject({ invoiceTotal: "36.00", basis: "ACTUAL" });
    expect(row("2")).toMatchObject({ invoiceTotal: null, basis: "UNCONFIRMED" });
    expect(row("3")).toMatchObject({ invoiceTotal: null, basis: "RECORDED" });
  });
});
