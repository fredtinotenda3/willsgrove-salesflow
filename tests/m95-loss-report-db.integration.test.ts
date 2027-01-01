import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** Milestone 95 on the database: which claims, credit notes and deliveries count, and that the figures equal the older totals. Synthetic data. OFF BY DEFAULT. */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M95T${Date.now().toString(36).toUpperCase()}`;

describe.skipIf(!RUN)("M95 lost sales, claims and returns on the database", () => {
  const ids = { user: "", customer: "", product: "", batch: "", invoices: {} as Record<string, string>, lines: {} as Record<string, string> };
  const day = (s: string) => new Date(`${s}T00:00:00Z`);
  const now = new Date("2026-07-01T08:00:00Z");
  const filters = (extra = {}) => ({ from: "2026-06-10", to: "2026-06-16", currency: "USD" as const, customerId: ids.customer, productId: null, ...extra });
  let count = 0;

  async function claim(x: { day: string; status?: "OPEN" | "REJECTED" | "RESOLVED"; invoice?: string; disputed: string; approved?: string; credited?: string; creditCurrency?: string | null; isDemo?: boolean }) {
    const { prisma } = await import("@/lib/prisma");
    const sapInvoiceId = ids.invoices[x.invoice ?? "USD"]!;
    return (await prisma.invoiceClaim.create({
      data: {
        claimReference: `${TAG}-${++count}`, customer: { connect: { id: ids.customer } }, sapInvoice: { connect: { id: sapInvoiceId } }, category: "DAMAGED_PRODUCTS", description: "x", reportedBy: { connect: { id: ids.user } }, claimDate: day(x.day), status: x.status ?? "OPEN", isDemo: x.isDemo ?? false,
        ...(x.status ? { resolvedAt: new Date("2026-06-14T08:00:00Z") } : {}),
        lines: { create: [{ sapInvoiceLine: { connect: { id: ids.lines[x.invoice ?? "USD"]! } }, sapItemDescriptionSnapshot: "Kale", disputeType: "AMOUNT_ONLY", disputedAmount: x.disputed, reason: "x" }] },
        ...(x.approved ? { resolutions: { create: [["400", "2026-06-12"], [x.approved, "2026-06-13"]].map(([amount, on]) => ({ decision: "PARTIAL_CREDIT_RECOMMENDED" as const, recordedBy: { connect: { id: ids.user } }, approvedBy: { connect: { id: ids.user } }, approvedAt: day(on!), approvedCreditAmount: amount })) } } : {}),
        ...(x.credited ? { creditNotes: { create: [{ sapCreditNoteDocNum: `${TAG}-${count}`, sapInvoice: { connect: { id: sapInvoiceId } }, creditNoteDate: day("2026-06-14"), currencyCode: x.creditCurrency === undefined ? "USD" : x.creditCurrency, amount: x.credited, recordedBy: { connect: { id: ids.user } } }] } } : {}),
      },
      select: { id: true },
    })).id;
  }
  async function delivery(x: { at: string; accepted: string; rejected: string; thrown?: string; currency?: string; isDemo?: boolean }) {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    const o = await prisma.customerOrder.create({
      data: {
        reference: generateOrderReference(), customerId: ids.customer, createdById: ids.user, source: "MANUAL", status: "READY_TO_INVOICE", currency: x.currency ?? "USD", isDemo: x.isDemo ?? false, createdAt: new Date(x.at),
        lines: { create: [{ lineNumber: 1, productId: ids.product, originalProductDescription: "Kale", requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "3.00" }] },
      },
      select: { id: true, lines: { select: { id: true } } },
    });
    const d = await prisma.dispatchRecord.create({ data: { orderId: o.id, status: "DELIVERED", createdById: ids.user, departedAt: new Date(x.at), lines: { create: [{ orderLineId: o.lines[0]!.id, dispatchedQuantity: "10" }] } }, select: { id: true, lines: { select: { id: true } } } });
    await prisma.deliveryRecord.create({
      data: {
        dispatchRecordId: d.id, outcome: x.rejected === "0" ? "ACCEPTED_IN_FULL" : "PARTIALLY_REJECTED", recordedById: ids.user, recordedAt: new Date(x.at),
        lines: { create: [{ dispatchLineId: d.lines[0]!.id, acceptedQuantity: x.accepted, rejectedQuantity: x.rejected, rejectionReason: x.rejected === "0" ? null : "Damaged", ...(x.thrown === undefined ? {} : { writtenOffQuantity: x.thrown, dispositionRecordedAt: now, dispositionRecordedById: ids.user }) }] },
      },
    });
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.user = (await prisma.user.create({ data: { name: TAG, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}-K`, itemName: `${TAG} Kale` }, select: { id: true } })).id;
    await prisma.productCost.create({ data: { productId: ids.product, currency: "USD", unitCost: "1.50", unitOfMeasure: "KG", source: "MANUAL", effectiveFrom: day("2026-01-01"), enteredById: ids.user } });
    ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.user, columnMapping: {}, totalRows: 1, importedInvoiceCount: 1, importedLineCount: 1, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
    for (const currency of ["USD", "ZWG"]) {
      const invoice = await prisma.sapInvoice.create({ data: { importBatchId: ids.batch, sapDocNum: `${TAG}${currency}`, rawSourceData: {}, currencyCode: currency, invoiceDate: day("2026-06-09"), total: "500", matchedCustomerId: ids.customer, lines: { create: [{ lineNumber: 1, sapItemCode: `${TAG}-K`, sapItemDescription: "Kale", quantityInvoiced: "1", unitPrice: "1", lineTotal: "1", rawSourceData: {} }] } }, select: { id: true, lines: { select: { id: true } } } });
      ids.invoices[currency] = invoice.id;
      ids.lines[currency] = invoice.lines[0]!.id;
    }
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const c = { customerId: ids.customer };
    await prisma.creditNote.deleteMany({ where: { recordedById: ids.user } });
    await prisma.claimResolution.deleteMany({ where: { claim: c } });
    await prisma.invoiceClaimLine.deleteMany({ where: { claim: c } });
    await prisma.invoiceClaim.deleteMany({ where: c });
    await prisma.deliveryRecord.deleteMany({ where: { dispatchRecord: { order: c } } });
    await prisma.dispatchRecord.deleteMany({ where: { order: c } });
    await prisma.orderLine.deleteMany({ where: { order: c } });
    await prisma.customerOrder.deleteMany({ where: c });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoice: { importBatchId: ids.batch } } });
    await prisma.sapInvoice.deleteMany({ where: { importBatchId: ids.batch } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.productCost.deleteMany({ where: { productId: ids.product } });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.user } });
  });

  it("counts claims by the day raised, in one currency, and what SAP gave back in that currency", async () => {
    const { getLossReport } = await import("@/lib/lost-sales/loss-report");
    await claim({ day: "2026-06-10", disputed: "40" });
    await claim({ day: "2026-06-16", disputed: "60", status: "RESOLVED", approved: "50", credited: "30" });
    await claim({ day: "2026-06-12", disputed: "20", status: "REJECTED" });
    await claim({ day: "2026-06-12", disputed: "10", status: "RESOLVED", credited: "10", creditCurrency: null });
    await claim({ day: "2026-06-12", disputed: "999", invoice: "ZWG", credited: "999", creditCurrency: "ZWG" });
    await claim({ day: "2026-06-12", disputed: "999", isDemo: true });
    await claim({ day: "2026-05-01", disputed: "7" });
    await claim({ day: "2026-05-01", disputed: "500", status: "RESOLVED" });
    const r = await getLossReport(filters(), now, true);
    expect(r.failed).toEqual([]);
    expect(r.claims!.raised).toMatchObject({ claims: 4, claimed: 130, rejected: 20, settledWithout: 30, open: 40, credited: 40 });
    expect(r.claims!.now).toMatchObject({ claims: 2, claimed: 47, oldest: 61, owed: 20, owedClaims: 1 });
    expect([r.claims!.otherCurrency, r.credits!.notes, r.credits!.amount, r.credits!.unlinked]).toEqual([1, 2, 40, 0]);
    const { prisma } = await import("@/lib/prisma");
    const { OPEN_CLAIM_STATUSES } = await import("@/lib/metrics/definitions");
    const zwg = await getLossReport(filters({ currency: "ZWG" }), now, true);
    expect(r.claims!.now.claims + zwg.claims!.now.claims).toBe(await prisma.invoiceClaim.count({ where: { customerId: ids.customer, isDemo: false, status: { in: [...OPEN_CLAIM_STATUSES] } } }));
  });

  it("counts returned goods by the Harare delivery day and agrees with the older write-off and return totals", async () => {
    const { getLossReport } = await import("@/lib/lost-sales/loss-report");
    // 22:30 UTC on 9 June is already 10 June in Harare; 22:30 UTC on 16 June is 17 June.
    await delivery({ at: "2026-06-09T22:30:00Z", accepted: "6", rejected: "4", thrown: "3" });
    await delivery({ at: "2026-06-12T08:00:00Z", accepted: "10", rejected: "0" });
    await delivery({ at: "2026-06-12T08:00:00Z", accepted: "8", rejected: "2" });
    await delivery({ at: "2026-06-16T22:30:00Z", accepted: "0", rejected: "10", thrown: "10" });
    await delivery({ at: "2026-06-12T08:00:00Z", accepted: "0", rejected: "10", thrown: "10", isDemo: true });
    await delivery({ at: "2026-06-12T08:00:00Z", accepted: "0", rejected: "10", thrown: "10", currency: "ZWG" });
    const r = (await getLossReport(filters(), now, true)).returns!;
    expect([r.lines, r.back, r.stock, r.thrown, r.unknown, r.percent]).toEqual([2, 18, 3, 9, 6, 20]);
    expect([r.loss, r.lossUnknown]).toEqual([4.5, 0]);
    const { getWriteOffs } = await import("@/lib/lost-sales/write-offs");
    const old = await getWriteOffs({ includeDemo: false, customerId: ids.customer, dateRange: { gte: new Date("2026-06-09T22:00:00Z"), lt: new Date("2026-06-16T22:00:00Z") } }, true);
    expect(JSON.stringify(old)).toContain("4.5");
    expect((await getLossReport(filters({ productId: ids.product }), now, true)).returns!.back).toBe(18);
  });

  it("reads no cost for somebody who may not see it, and no cost in another currency", async () => {
    const { getLossReport } = await import("@/lib/lost-sales/loss-report");
    for (const r of [await getLossReport(filters(), now, false), await getLossReport(filters({ currency: "ZWG" }), now, true)]) {
      expect(r.returns!.loss).toBeNull();
      expect(r.returns!.rows.every((x) => x.loss === null)).toBe(true);
    }
  });

  it("takes the lost sales from the one shortage report", async () => {
    const { getLossReport } = await import("@/lib/lost-sales/loss-report");
    const { getShortageReport } = await import("@/lib/lost-sales/shortage-report-queries");
    const r = await getLossReport(filters(), now, true);
    expect(r.shortage!.totals).toEqual((await getShortageReport({ ...filters(), period: "day" })).totals);
  });
});
