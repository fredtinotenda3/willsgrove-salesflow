import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Milestone 62 on the database: invoices are uploaded and compared, then a typed despatch sheet records the trip with
 * its date and costs; a late invoice joins it without a second hire. All data is synthetic. OFF BY DEFAULT.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M62T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m62-"));
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-only-secret";
const N = String(Date.now()).slice(-6);
const NUM = [`9${N}1`, `9${N}2`];
const PLATE = `${TAG}V`;

type Inv = { number: string; po: string; rows: [code: string, qty: string, price: string][] };

async function sapPdf(invoices: Inv[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Courier);
  for (const inv of invoices) {
    const totals = inv.rows.map(([, q, p]) => (Number(q) * Number(p)).toFixed(2));
    const sum = totals.reduce((s, t) => s + Number(t), 0).toFixed(2);
    const lines = [
      "                                                  FISCAL TAX INVOICE",
      `Number : ${inv.number}`, "Date : 23/12/2026", `Reference : ${inv.po}`, `Customer Code : ${TAG}-C`, "Customer Name : Test Shop",
      "Line   Item              Description                Quantity     Unit    Price      Discount       VAT             Total",
      ...inv.rows.map(([code, q, p], i) => `   ${i + 1}    ${TAG}${code}    ${code} loose        ${q}     KG      ${p}       0.00        0.00      ${totals[i]}`),
      "Received in Good Order", `Sub Total   USD ${sum}`, "Discount   USD 0.00", "VAT Total   USD 0.00", `Total       USD ${sum}`,
    ];
    const page = doc.addPage([842, 595]);
    lines.forEach((l, i) => page.drawText(l, { x: 20, y: 570 - i * 14, size: 7, font }));
  }
  return Buffer.from(await doc.save());
}

describe.skipIf(!RUN)("M62 despatch sheets", () => {
  const ids = { admin: "", customer: "", location: "", product: "" };
  const orderIds: string[] = [];
  const sheetFile = () => ({
    hiredTrucks: [PLATE],
    hiredTrucksAlsoGet: [],
    sheets: [{ id: TAG, date: "2026-12-22", vehicle: PLATE, driver: `${TAG} driver`, assistant: `${TAG} mate`, rows: NUM.map((n, i) => ({ invoice: n, customer: `TM ${TAG}town`, ...(i === 1 ? { date: "2026-12-20", delivered: "2026-12-23" } : {}) })) }],
  });

  async function invoiceAndCompare(i: number, beforeConfirm?: () => Promise<void>) {
    const { uploadInvoiceDocument, verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const { buildBatchRows } = await import("@/lib/invoice-documents/batch");
    const { confirmComparison } = await import("@/lib/invoice-first/compare");
    const { prisma } = await import("@/lib/prisma");
    const file = await sapPdf([{ number: `HRE${NUM[i]}`, po: `${TAG}-PO${i}`, rows: [["APL", "10.00", "2.00"]] }]);
    const admin = { id: ids.admin, role: "ADMINISTRATOR" };
    const u = await uploadInvoiceDocument({ buffer: file, name: `${i}.pdf` }, admin, null);
    if (!u.ok) throw new Error(u.message);
    const [row] = await buildBatchRows(await prisma.invoiceDocument.findMany({ where: { id: { in: u.ids } }, select: { id: true, status: true, extraction: true, originalFileName: true } }));
    expect(await verifyInvoiceDocument(row!.id, { reading: row!.reading, orderId: orderIds[i]!, acknowledgeMismatches: false, note: null }, admin)).toMatchObject({ ok: true });
    await beforeConfirm?.();
    expect(await confirmComparison(orderIds[i]!, admin)).toMatchObject({ ok: true });
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.location = (await prisma.customerLocation.create({ data: { customerId: ids.customer, label: `${TAG}town`, addressLine1: "1 Test Road" }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}APL`, itemName: "APL" }, select: { id: true } })).id;
    for (const i of [0, 1]) {
      orderIds.push((await prisma.customerOrder.create({
        data: {
          reference: generateOrderReference(), customerPoReference: `${TAG}-PO${i}`, customerId: ids.customer, customerLocationId: ids.location, createdById: ids.admin, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD",
          lines: { create: [{ lineNumber: 1, originalProductDescription: "Apples", productId: ids.product, requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2.00" }] },
        },
        select: { id: true },
      })).id);
    }
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const trips = (await prisma.trip.findMany({ where: { createdById: ids.admin }, select: { id: true } })).map((t) => t.id);
    const dispatches = (await prisma.dispatchRecord.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } })).map((d) => d.id);
    await prisma.deliveryLine.deleteMany({ where: { deliveryRecord: { dispatchRecordId: { in: dispatches } } } });
    await prisma.deliveryRecord.deleteMany({ where: { dispatchRecordId: { in: dispatches } } });
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecordId: { in: dispatches } } });
    await prisma.dispatchRecord.deleteMany({ where: { id: { in: dispatches } } });
    await prisma.tripStop.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.tripCostLine.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.tripCashAdvance.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.trip.deleteMany({ where: { id: { in: trips } } });
    await prisma.personnel.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.vehicle.deleteMany({ where: { registrationNumber: PLATE } });
    const invs = await prisma.sapInvoice.findMany({ where: { customerSapCode: `${TAG}-C` }, select: { id: true, importBatchId: true } });
    await prisma.auditEvent.deleteMany({ where: { actorId: ids.admin } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: invs.map((i) => i.importBatchId) } } });
    await prisma.invoiceDocument.deleteMany({ where: { uploadedById: ids.admin } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.product.deleteMany({ where: { id: ids.product } });
    await prisma.customerLocation.deleteMany({ where: { id: ids.location } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  it("records the trip from the sheet, adds a late invoice to it, and then does nothing", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { sheetFileSchema } = await import("@/lib/trips/backfill-core");
    const { planSheets, applySheets } = await import("@/lib/trips/backfill");
    const file = sheetFileSchema.parse(sheetFile());

    // Verified against an order but no line matched yet: it is still that order's invoice, so the report says to compare.
    await invoiceAndCompare(0, async () => {
      const lines = await prisma.sapInvoiceLine.findMany({ where: { sapInvoice: { sapDocNum: `HRE${NUM[0]}` } }, select: { id: true, matchedOrderId: true, matchedOrderLineId: true } });
      for (const l of lines) await prisma.sapInvoiceLine.update({ where: { id: l.id }, data: { matchedOrderId: null, matchedOrderLineId: null } });
      expect((await planSheets(file)).plans[0]!.left[0]!.reason).toContain("is not ready: compare it");
      for (const l of lines) await prisma.sapInvoiceLine.update({ where: { id: l.id }, data: { matchedOrderId: l.matchedOrderId, matchedOrderLineId: l.matchedOrderLineId } });
    });
    const first = (await planSheets(file)).plans[0]!;
    expect(first.blockers).toEqual([]);
    expect([first.hired, first.orders.length, first.left.map((l) => l.reason)]).toEqual([true, 1, ["not in the system: upload its PDF and compare it"]]);
    expect(first.costs!.hire).toBe("200.00");
    expect(first.costs!.cash.some((c) => c.purpose === "DRIVER_ALLOWANCE" || c.purpose === "TOLLS")).toBe(false);
    expect(await prisma.trip.count({ where: { createdById: ids.admin } })).toBe(0); // planning alone writes nothing

    expect(await applySheets([first], ids.admin)).toMatchObject([{ ok: true }]);
    const trip = await prisma.trip.findFirstOrThrow({ where: { createdById: ids.admin }, include: { costLines: true, dispatchRecords: true } });
    expect([trip.status, trip.departedAt?.toISOString(), trip.returnedAt?.toISOString()]).toEqual(["COMPLETED", "2026-12-22T04:00:00.000Z", "2026-12-22T16:00:00.000Z"]);
    expect(trip.costLines.map((l) => [l.category, l.amount.toFixed(2)])).toEqual([["VEHICLE_HIRE", "200.00"]]);

    await invoiceAndCompare(1);
    const second = (await planSheets(file)).plans[0]!;
    expect([second.existing?.id, second.orders.length, second.costs]).toEqual([trip.id, 1, null]);
    expect(await applySheets([second], ids.admin)).toMatchObject([{ ok: true }]);
    const dispatches = await prisma.dispatchRecord.findMany({ where: { tripId: trip.id }, orderBy: { createdAt: "asc" }, select: { status: true, departedAt: true, deliveryRecord: { select: { outcome: true, recordedAt: true } } } });
    expect(dispatches.map((d) => [d.status, d.departedAt?.toISOString(), d.deliveryRecord?.recordedAt.toISOString()])).toEqual([
      ["DELIVERED", "2026-12-22T04:00:00.000Z", "2026-12-22T16:00:00.000Z"],
      ["DELIVERED", "2026-12-20T04:00:00.000Z", "2026-12-23T16:00:00.000Z"],
    ]);
    expect(await prisma.tripCostLine.count({ where: { tripId: trip.id } })).toBe(1);

    const third = (await planSheets(file)).plans[0]!;
    expect(third.orders).toHaveLength(0);
    expect(third.blockers).toContain("nothing new to add");
  });
});
