import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Milestone 75 on the database: a route's invoices are verified, linked and compared in one run, doubtful ones are
 * left, and a sheet marked on the road records the departure and nothing more. Synthetic data. OFF BY DEFAULT.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M75T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m75-"));
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-only-secret";
const N = String(Date.now()).slice(-6);
const num = (i: number) => `7${N}${i}`;
const PLATE = `${TAG}V`;

type Inv = { number: string; po: string; rows: [code: string, qty: string][] };
async function pdf(invoices: Inv[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Courier);
  for (const inv of invoices) {
    const sum = inv.rows.reduce((s, [, q]) => s + Number(q) * 2, 0).toFixed(2);
    const lines = [
      "                                                  FISCAL TAX INVOICE",
      `Number : ${inv.number}`, "Date : 28/12/2026", `Reference : ${inv.po}`, `Customer Code : ${TAG}-C`, "Customer Name : Test Shop",
      "Line   Item              Description                Quantity     Unit    Price      Discount       VAT             Total",
      ...inv.rows.map(([code, q], i) => `   ${i + 1}    ${TAG}${code}    ${code} loose        ${q}     KG      2.00       0.00        0.00      ${(Number(q) * 2).toFixed(2)}`),
      "Received in Good Order", `Sub Total   USD ${sum}`, "Discount   USD 0.00", "VAT Total   USD 0.00", `Total       USD ${sum}`,
    ];
    const page = doc.addPage([842, 595]);
    lines.forEach((l, i) => page.drawText(l, { x: 20, y: 570 - i * 14, size: 7, font }));
  }
  return Buffer.from(await doc.save());
}

describe.skipIf(!RUN)("M75 route invoices", () => {
  const ids = { admin: "", customer: "", location: "", a: "", b: "" };
  const refs: string[] = [];
  const orderIds: string[] = [];
  const actor = () => ({ id: ids.admin, role: "ADMINISTRATOR" });

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" } })).id;
    ids.location = (await prisma.customerLocation.create({ data: { customerId: ids.customer, label: `${TAG}town`, addressLine1: "1 Test Road" } })).id;
    ids.a = (await prisma.product.create({ data: { sapItemCode: `${TAG}A`, itemName: "A" } })).id;
    ids.b = (await prisma.product.create({ data: { sapItemCode: `${TAG}B`, itemName: "B" } })).id;
    for (const i of [0, 1, 2]) {
      const line = (lineNumber: number, productId: string) => ({ lineNumber, originalProductDescription: "x", productId, requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2.00" });
      const o = await prisma.customerOrder.create({ data: { reference: generateOrderReference(), customerPoReference: `${TAG}-PO${i}`, customerId: ids.customer, customerLocationId: ids.location, createdById: ids.admin, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD", lines: { create: [line(1, ids.a), line(2, ids.b)] } } });
      orderIds.push(o.id);
      refs.push(o.reference);
    }
    const { uploadInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const file = await pdf([
      { number: `HRE${num(0)}`, po: `${TAG}-PO0`, rows: [["A", "10.00"]] }, // B is short
      { number: `HRE${num(1)}`, po: "", rows: [["A", "4.00"]] }, // no PO; fits order 1
      { number: `HRE${num(2)}`, po: "", rows: [["A", "7.00"]] }, // no PO; more than order 1 still has open
      { number: `HRE${num(3)}`, po: `${TAG}-PO2`, rows: [["A", "12.00"], ["B", "10.00"]] }, // over-invoiced
      { number: `HRE${num(4)}`, po: "NOBODY", rows: [["A", "1.00"]] },
    ]);
    const u = await uploadInvoiceDocument({ buffer: file, name: "route.pdf" }, actor(), null);
    if (!u.ok || u.ids.length !== 5) throw new Error("upload");
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const trips = (await prisma.trip.findMany({ where: { createdById: ids.admin }, select: { id: true } })).map((t) => t.id);
    const inOrders = { orderId: { in: orderIds } };
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecord: inOrders } });
    await prisma.dispatchRecord.deleteMany({ where: inOrders });
    await prisma.tripStop.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.tripCostLine.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.tripCashAdvance.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.trip.deleteMany({ where: { id: { in: trips } } });
    await prisma.personnel.deleteMany({ where: { name: { startsWith: TAG } } });
    await prisma.vehicle.deleteMany({ where: { registrationNumber: PLATE } });
    await prisma.lostSaleRecord.deleteMany({ where: { unfulfilledDemand: inOrders } });
    await prisma.unfulfilledDemand.deleteMany({ where: inOrders });
    await prisma.orderLineInvoiceDifference.deleteMany({ where: inOrders });
    const invs = await prisma.sapInvoice.findMany({ where: { customerSapCode: `${TAG}-C` }, select: { id: true, importBatchId: true } });
    await prisma.auditEvent.deleteMany({ where: { actorId: ids.admin } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: invs.map((i) => i.id) } } });
    await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: invs.map((i) => i.importBatchId) } } });
    await prisma.invoiceDocument.deleteMany({ where: { uploadedById: ids.admin } });
    await prisma.orderStatusHistory.deleteMany({ where: inOrders });
    await prisma.orderLine.deleteMany({ where: inOrders });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.a, ids.b] } } });
    await prisma.customerLocation.deleteMany({ where: { id: ids.location } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  const file = () => ({
    invoices: [0, 1, 2, 3, 4, 9].map((i) => ({ invoice: num(i), customer: "Shop", ...(i === 1 || i === 2 ? { order: refs[1]! } : {}) })),
    keepOpen: [{ order: refs[1]!, why: "another invoice is coming" }],
  });

  it("links what is certain, compares it, leaves the rest, and does nothing the second time", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { planRoute, applyRoute } = await import("@/lib/invoice-first/route-batch");
    const plan = await planRoute(file());
    expect(plan.invoices.map((i) => [i.action, i.order?.reference ?? null])).toEqual([["LINK", refs[0]], ["LINK", refs[1]], ["LEFT", null], ["LINK", refs[2]], ["LEFT", null], ["LEFT", null]]);
    expect(plan.invoices[2]!.why).toContain("invoiced 7, still open 6");
    expect(plan.invoices[5]!.why).toContain("not uploaded");
    expect(plan.orders.find((o) => o.id === orderIds[0])).toMatchObject({ preview: { ordered: "40.00", shortLines: 1, short: "20.00" } });
    expect(await prisma.sapInvoice.count({ where: { customerSapCode: `${TAG}-C` } })).toBe(0); // a preview writes nothing

    const results = await applyRoute(plan, actor(), "Not on the invoice.", () => {});
    expect(results.filter((r) => !r.ok)).toEqual([]);
    const orders = await prisma.customerOrder.findMany({ where: { id: { in: orderIds } }, select: { id: true, comparedAt: true } });
    const compared = (i: number) => orders.find((o) => o.id === orderIds[i])!.comparedAt !== null;
    expect([compared(0), compared(1), compared(2)]).toEqual([true, false, true]); // the second is held in the file
    expect(results.filter((r) => r.message.includes("compared by PO number"))).toHaveLength(2); // M84: more than ordered is noted, not stopped
    const lost = await prisma.lostSaleRecord.findMany({ where: { unfulfilledDemand: { orderId: { in: orderIds } } }, select: { quantity: true, confirmedById: true } });
    expect(lost.map((l) => [l.quantity.toString(), l.confirmedById])).toEqual([["10", ids.admin]]);
    expect(await prisma.orderLineInvoiceDifference.count({ where: { orderId: { in: orderIds } } })).toBe(2);

    const again = await planRoute(file());
    expect(again.invoices.filter((i) => i.action === "LINK")).toEqual([]);
    await applyRoute(again, actor(), "Not on the invoice.", () => {});
    expect(await prisma.lostSaleRecord.count({ where: { unfulfilledDemand: { orderId: { in: orderIds } } } })).toBe(1);
  });

  it("records a sheet on the road as departed: nothing delivered, nothing returned, one hire", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { sheetFileSchema } = await import("@/lib/trips/backfill-core");
    const { planSheets, applySheets } = await import("@/lib/trips/backfill");
    const sheets = sheetFileSchema.parse({ hiredTrucks: [PLATE], sheets: [{ id: TAG, date: "2026-12-28", vehicle: PLATE, driver: `${TAG} driver`, assistant: `${TAG} mate`, onTheRoad: true, rows: [{ invoice: num(0), customer: `TM ${TAG}town` }] }] });
    expect(await applySheets((await planSheets(sheets)).plans, ids.admin)).toMatchObject([{ ok: true }]);
    const trip = await prisma.trip.findFirstOrThrow({ where: { createdById: ids.admin }, include: { costLines: true, dispatchRecords: { include: { deliveryRecord: true } } } });
    expect([trip.status, trip.returnedAt, trip.costLines.length, trip.dispatchRecords.map((d) => [d.status, d.deliveryRecord])]).toEqual(["DEPARTED", null, 1, [["DEPARTED", null]]]);
    const second = (await planSheets(sheets)).plans[0]!;
    expect(second.blockers).toContain("nothing new to add");
    expect(await applySheets([second], ids.admin)).toEqual([]);
  });
});
