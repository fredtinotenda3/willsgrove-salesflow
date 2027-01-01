import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 98 on the database: Power BI shows what the reports show, and its logins can do nothing else. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M98T${Date.now().toString(36).toUpperCase()}`;
// February of a year long ago, another one each run, so whole-business totals are this test's own.
const Y = 1920 + Math.floor(Math.random() * 90);
const [FROM, TO] = [`${Y}-02-01`, `${Y}-02-28`];

describe.skipIf(!RUN)("M98 Power BI views on the database", () => {
  const ids = { user: "", customer: "", product: "", batch: "", vehicle: "", driver: "", assistant: "", order: "", invoice: "" };
  const at = (s: string) => new Date(s);
  const db = async () => (await import("@/lib/prisma")).prisma;
  const ask = async <T = Record<string, unknown>>(sql: string) => (await db()).$queryRawUnsafe<T[]>(sql);
  const n = async (sql: string) => Number((await ask<{ n: unknown }>(sql))[0]!.n);

  async function order(x: { day: string | null; created?: string; quantity?: string; price?: string | null; cost?: string | null; currency?: string; isDemo?: boolean; source?: "MANUAL" | "SAP_INVOICE"; status?: "READY_TO_INVOICE" | "CANCELLED"; short?: string; asked?: string }) {
    const prisma = await db();
    const { generateOrderReference } = await import("@/lib/orders");
    const o = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerId: ids.customer, createdById: ids.user, source: x.source ?? "MANUAL", status: x.status ?? "READY_TO_INVOICE", currency: x.currency ?? "USD", isDemo: x.isDemo ?? false,
        orderDate: x.day ? at(`${x.day}T00:00:00Z`) : null, requestedDeliveryDate: x.asked ? at(`${x.asked}T00:00:00Z`) : null, createdAt: at(x.created ?? `${Y}-02-05T08:00:00Z`), comparedAt: at(`${Y}-02-06T08:00:00Z`), comparedById: ids.user,
        lines: { create: [{ lineNumber: 1, originalProductDescription: `${TAG} pears`, productId: ids.product, requestedQuantity: x.quantity ?? "10", requestedUnitCode: " kg ", customerUnitPrice: x.price === undefined ? "2.00" : x.price, unitCost: x.cost === undefined ? "1.20" : x.cost, unitCostSource: "ENTERED" }] },
      },
      select: { id: true, lines: { select: { id: true } } },
    });
    const line = o.lines[0]!.id;
    if (x.short) {
      const d = await prisma.orderLineInvoiceDifference.create({ data: { orderId: o.id, orderLineId: line, reason: "NOT_AVAILABLE_AT_INVOICING", invoicedQuantity: "0", createdById: ids.user }, select: { id: true } });
      await prisma.unfulfilledDemand.create({ data: { invoiceDifferenceId: d.id, orderId: o.id, orderLineId: line, customerId: ids.customer, source: "INVOICE_COMPARISON", productDescriptionSnapshot: "pears", requestedQuantity: "10", foundQuantity: "0", unavailableQuantity: x.short, confirmedLostQuantity: x.short, status: "CONFIRMED_LOST" } });
    }
    return { id: o.id, line };
  }
  async function trip(name: string, orders: { id: string; line: string; rejected?: string; thrown?: string }[]) {
    const prisma = await db();
    const t = await prisma.trip.create({ data: { reference: `TRP-${TAG}-${name}`, vehicleId: ids.vehicle, driverId: ids.driver, assistantId: ids.assistant, createdById: ids.user, status: "COMPLETED", departedAt: at(`${Y}-02-12T22:30:00Z`), cashAdvances: { create: [{ purpose: "FUEL", currency: "USD", amount: "7", issuedById: ids.user, receivedById: ids.driver }] } }, select: { id: true } });
    for (const o of orders) {
      const r = await prisma.dispatchRecord.create({ data: { orderId: o.id, tripId: t.id, status: "DELIVERED", departedAt: at(`${Y}-02-12T22:30:00Z`), createdById: ids.user, lines: { create: [{ orderLineId: o.line, dispatchedQuantity: "10" }] } }, select: { id: true, lines: { select: { id: true } } } });
      await prisma.deliveryRecord.create({ data: { dispatchRecordId: r.id, recordedById: ids.user, recordedAt: at(`${Y}-02-13T12:00:00Z`), outcome: o.rejected ? "PARTIALLY_REJECTED" : "ACCEPTED_IN_FULL", recipientName: "Shop", lines: { create: [{ dispatchLineId: r.lines[0]!.id, acceptedQuantity: String(10 - Number(o.rejected ?? 0)), rejectedQuantity: o.rejected ?? "0", ...(o.thrown ? { rejectionReason: "QUALITY", writtenOffQuantity: o.thrown, dispositionRecordedAt: at(`${Y}-02-14T08:00:00Z`), dispositionRecordedById: ids.user } : {}) }] } } });
    }
    return t.id;
  }
  async function invoice(x: { subtotal?: string | null; tax?: string | null; total?: string | null; lines: (string | null)[]; source?: "CSV_IMPORT" | "SALESFLOW_RECORD"; currency?: string; cancelled?: boolean; isDemo?: boolean }, i: number) {
    const prisma = await db();
    return (await prisma.sapInvoice.create({
      data: {
        importBatchId: ids.batch, sapDocNum: `${TAG}-${i}`, source: x.source ?? "CSV_IMPORT", matchedCustomerId: ids.customer, invoiceDate: at(`${Y}-02-10T00:00:00Z`), currencyCode: x.currency ?? "USD", isCancelledOrReversed: x.cancelled ?? false, isDemo: x.isDemo ?? false,
        subtotal: x.subtotal ?? null, taxTotal: x.tax ?? null, total: x.total ?? null, rawSourceData: {}, lines: { create: x.lines.map((v, k) => ({ lineNumber: k + 1, quantityInvoiced: "1", unitPrice: "3.00", lineTotal: v, rawSourceData: {} })) },
      },
      select: { id: true },
    })).id;
  }

  beforeAll(async () => {
    const prisma = await db();
    ids.user = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, email: `${TAG.toLowerCase()}-shop@example.test`, phone: `${TAG}-PHONE`, tin: `${TAG}-TIN` }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}-P`, itemName: `${TAG} pears`, unitOfMeasure: "KG" }, select: { id: true } })).id;
    ids.vehicle = (await prisma.vehicle.create({ data: { registrationNumber: TAG, createdById: ids.user }, select: { id: true } })).id;
    [ids.driver, ids.assistant] = (await Promise.all((["DRIVER", "DRIVER_ASSISTANT"] as const).map((role) => prisma.personnel.create({ data: { name: `${TAG} ${role}`, role, createdById: ids.user }, select: { id: true } })))).map((p) => p.id) as [string, string];
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.user, columnMapping: {}, totalRows: 1, importedInvoiceCount: 1, importedLineCount: 1, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;

    const first = await order({ day: `${Y}-02-05`, asked: `${Y}-02-13` });
    ids.order = first.id;
    const second = await order({ day: `${Y}-02-05`, asked: `${Y}-02-12` });
    await trip("FULL", [{ ...first, rejected: "4", thrown: "3" }, second]);
    await trip("PART", [await order({ day: `${Y}-02-06`, cost: null })]);
    await order({ day: `${Y}-02-07`, short: "4" });
    await order({ day: `${Y}-02-07`, price: null, short: "5" });
    // No order date, entered 23:30 UTC on 31 January: 1 February in Harare.
    await order({ day: null, created: `${Y}-01-31T23:30:00Z`, quantity: "1" });
    await order({ day: `${Y}-02-08`, currency: "ZWG", quantity: "1000" });
    await order({ day: `${Y}-02-08`, isDemo: true, quantity: "5000" });
    await order({ day: `${Y}-02-08`, source: "SAP_INVOICE", quantity: "6000" });
    await order({ day: `${Y}-02-08`, status: "CANCELLED", quantity: "7000" });

    const all = [
      { subtotal: "6", tax: "0.90", total: "6.90", lines: ["3", "3"] }, // net 6, lines are net
      { subtotal: null, tax: "0.90", total: "6.90", lines: ["3.45", "3.45"] }, // net 6, lines hold VAT
      { subtotal: "5", tax: null, total: "5", lines: ["5"] }, // no VAT, shown by SAP's own figures
      { subtotal: null, tax: null, total: "9", lines: ["9"] }, // not proven
      { subtotal: "5", tax: null, total: "5", lines: [null] }, // not proven: a line without a value
      { subtotal: "8", tax: "0", total: "8", lines: ["8"], source: "SALESFLOW_RECORD" as const },
      { subtotal: "70", tax: "0", total: "70", lines: ["70"], currency: "ZWG" },
      { subtotal: "80", tax: "0", total: "80", lines: ["80"], cancelled: true },
      { subtotal: "90", tax: "0", total: "90", lines: ["90"], isDemo: true },
    ];
    for (const [i, x] of all.entries()) { const id = await invoice(x, i); if (i === 0) ids.invoice = id; }
    const bought = await prisma.sapInvoiceLine.findFirstOrThrow({ where: { sapInvoiceId: ids.invoice }, select: { id: true } });
    const claim = await prisma.invoiceClaim.create({ data: { claimReference: `CLM-${TAG}`, customerId: ids.customer, sapInvoiceId: ids.invoice, claimDate: at(`${Y}-02-15T00:00:00Z`), category: "QUALITY_ISSUE", description: "test", status: "OPEN", reportedById: ids.user, lines: { create: [{ sapInvoiceLineId: bought.id, disputeType: "QUANTITY", rejectedQuantity: "1", acceptedQuantity: "0", reason: "test" }] } }, select: { id: true } });
    await prisma.creditNote.create({ data: { sapCreditNoteDocNum: `CN-${TAG}`, claimId: claim.id, sapInvoiceId: ids.invoice, creditNoteDate: at(`${Y}-02-20T00:00:00Z`), amount: "2.50", recordedById: ids.user } });

    const { buildPowerBi, setLogin } = await import("@/lib/powerbi/setup");
    const { storeContribution } = await import("@/lib/powerbi/store");
    await buildPowerBi();
    await storeContribution();
    await setLogin("staff");
    await setLogin("managers");
  }, 120_000);

  afterAll(async () => { const { removeLogin } = await import("@/lib/powerbi/setup"); await removeLogin("staff"); await removeLogin("managers"); });

  it("gives the same totals as the reports, and they are not all nothing", async () => {
    const { checkPowerBi } = await import("@/lib/powerbi/check");
    const checks = await checkPowerBi(FROM, TO);
    expect(checks.filter((c) => !c.same)).toEqual([]);
    const value = Object.fromEntries(checks.map((c) => [c.figure, Number(c.powerBi.toFixed(2))]));
    expect(value).toMatchObject({
      "Orders received": 7, "Value ordered": 82, "Lost sales": 8, "Invoiced sales before VAT": 17, "Invoices not confirmed": 2, "Claims raised": 1, "Value claimed": 3, "Credit notes": 2.5,
      "Goods that came back, at order price": 8, "Orders that left": 3, "Accepted in full": 2, "On time": 1, "Value that left": 60, "Trips that left": 2,
      // Accepted 6 + 10 at 2.00 = 32; bought 16 at 1.20 = 19.20; 3 thrown away = 3.60; trip 7. The trip without a cost adds nothing.
      "Contribution, by trip": 2.2, "Contribution, by order line": 2.2,
    });
  });
  it("keeps USD and ZWG apart, and puts an order without a date on the Harare day it was entered", async () => {
    expect(await n(`SELECT SUM(l.ordered_value) AS n FROM reporting.order_lines l JOIN reporting.orders o USING (order_id) WHERE o.currency = 'ZWG' AND o.customer_id = '${ids.customer}'`)).toBe(2000);
    expect(await n(`SELECT COUNT(*) AS n FROM reporting.orders WHERE customer_id = '${ids.customer}' AND order_day = '${Y}-02-01'`)).toBe(1);
  });
  it("leaves a figure empty when a price or a cost is missing: never nothing, never a part", async () => {
    expect(await n(`SELECT COUNT(*) AS n FROM reporting.order_lines l JOIN reporting.orders o USING (order_id) WHERE o.customer_id = '${ids.customer}' AND l.not_supplied_quantity = 5 AND l.not_supplied_value IS NULL AND l.ordered_value IS NULL`)).toBe(1);
    expect(await ask(`SELECT r.contribution, r.purchase_cost, r.result FROM reporting.trip_results r JOIN reporting.trips t USING (trip_id) WHERE t.reference = 'TRP-${TAG}-PART'`)).toEqual([{ contribution: null, purchase_cost: null, result: "No line with both a cost and a price" }]);
  });
  it("decides what an invoice proves exactly as the app does, for every invoice here", async () => {
    const prisma = await db();
    const { classifyInvoice } = await import("@/lib/invoiced-revenue/core");
    const invoices = await prisma.sapInvoice.findMany({ where: { isDemo: false, isCancelledOrReversed: false }, select: { id: true, source: true, subtotal: true, taxTotal: true, total: true, lines: { select: { netAmount: true, lineTotal: true } } } });
    const views = new Map((await ask<{ invoice_id: string; basis: string; net: string | null; lines: bigint }>(`SELECT i.invoice_id, i.basis, ROUND(i.net_value, 2)::text AS net, (SELECT COUNT(*) FROM reporting.sap_invoice_lines l WHERE l.invoice_id = i.invoice_id) AS lines FROM reporting.sap_invoices i`)).map((v) => [v.invoice_id, v]));
    expect(views.size).toBe(invoices.length);
    for (const i of invoices) {
      const app = classifyInvoice(i as never);
      const v = views.get(i.id)!;
      expect({ id: i.id, basis: v.basis, net: v.net, lines: Number(v.lines) }).toEqual({ id: i.id, basis: app.basis, net: app.net, lines: app.lineNetKnown ? i.lines.length : 0 });
    }
  });
  it("puts every waiting order on the step of the Orders page", async () => {
    const { getOrderStageCounts } = await import("@/lib/order-queries");
    const c = await getOrderStageCounts();
    const steps = Object.fromEntries((await ask<{ step: string; n: bigint }>(`SELECT step, COUNT(*) AS n FROM reporting.orders_waiting GROUP BY step`)).map((s) => [s.step, Number(s.n)]));
    expect(steps).toEqual(Object.fromEntries([["Received", c.received], ["To compare", c.awaitingComparison], ["Ready to dispatch", c.readyToDispatch], ["Out for delivery", c.dispatched]].filter(([, v]) => v !== 0)));
  });
  it("holds no e-mail, phone or tax number of a customer", async () => {
    for (const v of (await import("@/lib/powerbi/views")).VIEWS) {
      expect(await n(`SELECT COUNT(*) AS n FROM reporting.${v.name} x WHERE x::text ILIKE '%${TAG}-PHONE%' OR x::text ILIKE '%${TAG}-TIN%' OR x::text LIKE '%@example.test%'`), v.name).toBe(0);
    }
  });
  it("renews without leaving old rows, also when two run at once", async () => {
    const { storeContribution } = await import("@/lib/powerbi/store");
    const before = await n(`SELECT COUNT(*) AS n FROM reporting.contribution_lines`);
    await Promise.all([storeContribution(), storeContribution()]);
    expect(await n(`SELECT COUNT(*) AS n FROM reporting.contribution_lines`)).toBe(before);
  });
  describe("the logins", () => {
    const as = async (who: "staff" | "managers", sql: string) => {
      const prisma = await db();
      const { ROLES } = await import("@/lib/powerbi/views");
      return prisma.$transaction(async (tx) => { await tx.$executeRawUnsafe(`SET LOCAL ROLE ${ROLES[who]}`); return tx.$queryRawUnsafe(sql); }).then(() => "allowed", (e: Error) => (/permission denied/.test(e.message) ? "refused" : e.message));
    };
    it("staff read everything but costs and salespeople; managers read all", async () => {
      for (const v of (await import("@/lib/powerbi/views")).VIEWS) {
        expect(await as("staff", `SELECT COUNT(*) FROM reporting.${v.name}`), v.name).toBe(v.audience === "staff" ? "allowed" : "refused");
        expect(await as("managers", `SELECT COUNT(*) FROM reporting.${v.name}`), v.name).toBe("allowed");
      }
    });
    it("neither reads a table, or the stored results behind a view, or changes anything", async () => {
      for (const who of ["staff", "managers"] as const) {
        for (const sql of [`SELECT 1 FROM "User"`, `SELECT 1 FROM "Customer"`, `SELECT 1 FROM "OrderLine"`, `SELECT 1 FROM "ProductCost"`, `SELECT 1 FROM reporting_store.contribution_lines`, `DELETE FROM reporting.products`, `UPDATE reporting.customers SET customer = 'x'`, `CREATE TABLE reporting.x (a int)`, `CREATE TABLE public.x (a int)`, `DROP VIEW reporting.orders`]) {
          expect(await as(who, sql), `${who}: ${sql}`).toMatch(/refused|must be owner/);
        }
      }
    });
    it("is not given when it could read more, and nothing is changed then", async () => {
      const prisma = await db();
      const { ROLES } = await import("@/lib/powerbi/views");
      const { buildPowerBi } = await import("@/lib/powerbi/setup");
      await prisma.$executeRawUnsafe(`GRANT SELECT ON "Customer" TO ${ROLES.staff}`);
      await expect(buildPowerBi()).rejects.toThrow(/could do more than read its views/);
      expect(await as("staff", `SELECT 1 FROM reporting.orders LIMIT 1`)).toBe("allowed");
      await prisma.$executeRawUnsafe(`REVOKE SELECT ON "Customer" FROM ${ROLES.staff}`);
      expect((await buildPowerBi()).logins).toEqual(["staff", "managers"]);
    });
  });
});
