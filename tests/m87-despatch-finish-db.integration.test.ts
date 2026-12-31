import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Milestone 87 on the database: a truck on the road is declared back, goods that left with no order get one from their
 * invoice, and the trip is settled only when complete, by someone allowed to. All data is synthetic. OFF BY DEFAULT.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M87T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m87-"));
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

/** M88: the connection is lost once, before or after the trip was saved. */
const lose = vi.hoisted(() => ({ when: null as null | "before" | "after" }));
vi.mock("@/lib/trips/plan", async (original) => {
  const real = await original<typeof import("@/lib/trips/plan")>();
  const planTrip: typeof real.planTrip = async (...args) => {
    const when = lose.when;
    lose.when = null;
    const lost = () => Object.assign(new Error("Transaction API error: Transaction not found."), { code: "P2028" });
    if (when === "before") throw lost();
    const result = await real.planTrip(...args);
    if (when === "after") throw lost();
    return result;
  };
  return { ...real, planTrip };
});

describe.skipIf(!RUN)("M87 finishing despatch sheets", () => {
  const ids = { admin: "", customer: "", location: "", product: "" };
  const orderIds: string[] = [];
  const sheetFile = () => ({
    hiredTrucks: [PLATE],
    hiredTrucksAlsoGet: [],
    sheets: [{ id: TAG, date: "2026-12-22", vehicle: PLATE, driver: `${TAG} driver`, assistant: `${TAG} mate`, onTheRoad: true, rows: NUM.map((n) => ({ invoice: n, customer: `TM ${TAG}town` })) }],
  });

  async function invoiceAndCompare(i: number) {
    const { uploadInvoiceDocument, verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const { buildBatchRows } = await import("@/lib/invoice-documents/batch");
    const { confirmComparison } = await import("@/lib/invoice-first/compare");
    const { prisma } = await import("@/lib/prisma");
    const file = await sapPdf([{ number: `HRE${NUM[i]}`, po: `${TAG}-PO${i}`, rows: [["APL", "10.00", "2.00"]] }]);
    const admin = { id: ids.admin, role: "ADMINISTRATOR" };
    const u = await uploadInvoiceDocument({ buffer: file, name: `${i}.pdf` }, admin, null);
    if (!u.ok) throw new Error(u.message);
    const [row] = await buildBatchRows(await prisma.invoiceDocument.findMany({ where: { id: { in: u.ids } }, select: { id: true, status: true, extraction: true, originalFileName: true } }));
    expect(await verifyInvoiceDocument(row!.id, { reading: row!.reading, orderId: orderIds[i] ?? null, acknowledgeMismatches: false, note: null }, admin)).toMatchObject({ ok: true });
    if (!orderIds[i]) return;
    expect(await confirmComparison(orderIds[i]!, admin)).toMatchObject({ ok: true });
  }

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" }, select: { id: true } })).id;
    ids.location = (await prisma.customerLocation.create({ data: { customerId: ids.customer, label: `${TAG}town`, addressLine1: "1 Test Road" }, select: { id: true } })).id;
    ids.product = (await prisma.product.create({ data: { sapItemCode: `${TAG}APL`, itemName: "APL" }, select: { id: true } })).id;
    for (const i of [0]) {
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
    await prisma.tripSettlementLine.deleteMany({ where: { settlement: { tripId: { in: trips } } } });
    await prisma.tripCashReturn.deleteMany({ where: { settlement: { tripId: { in: trips } } } });
    await prisma.tripSettlement.deleteMany({ where: { tripId: { in: trips } } });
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

  it("declares the truck back, makes the missing order, and settles only a complete trip", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { sheetFileSchema } = await import("@/lib/trips/backfill-core");
    const { planSheets, applySheets } = await import("@/lib/trips/backfill");
    const { ordersToCreate, createSheetOrders, planSettlement, settleSheets } = await import("@/lib/trips/backfill-finish");
    const file = sheetFileSchema.parse(sheetFile());
    const admin = { id: ids.admin, role: "ADMINISTRATOR" };
    const plan = async () => (await planSheets(file)).plans;
    const WHY = "Only one administrator, entered from paper";

    // No truck on the sheet: nothing is recorded and no vehicle is made up.
    const noTruck = (await planSheets(sheetFileSchema.parse({ ...sheetFile(), sheets: [{ ...sheetFile().sheets[0], vehicle: "" }] }))).plans[0]!;
    expect([noTruck.blockers.some((b) => b.startsWith("no truck named")), noTruck.addVehicle]).toEqual([true, false]);

    await invoiceAndCompare(0);
    // Lost before saving: nothing is there. Lost after saving: the next run finds the trip and carries on with it.
    file.sheets[0]!.assignedByOffice = "truck X";
    lose.when = "before";
    expect(await applySheets(await plan(), ids.admin)).toMatchObject([{ ok: false, retry: true }]);
    expect(await prisma.trip.count({ where: { createdById: ids.admin } })).toBe(0);
    lose.when = "after";
    expect(await applySheets(await plan(), ids.admin)).toMatchObject([{ ok: false, retry: true }]);
    expect(await applySheets(await plan(), ids.admin)).toMatchObject([{ ok: true }]);
    expect(await prisma.trip.count({ where: { createdById: ids.admin } })).toBe(1);
    expect((await prisma.trip.findFirstOrThrow({ where: { createdById: ids.admin } })).notes).toContain("Not written on the sheet, assigned by the office: truck X.");
    const trip = await prisma.trip.findFirstOrThrow({ where: { createdById: ids.admin }, select: { id: true, status: true } });
    expect(trip.status).toBe("DEPARTED");
    await prisma.tripCashAdvance.create({ data: { tripId: trip.id, currency: "USD", amount: "30.00", purpose: "OTHER", issuedById: ids.admin, receivedById: (await prisma.trip.findUniqueOrThrow({ where: { id: trip.id }, select: { driverId: true } })).driverId } });
    expect((await planSettlement(await plan(), true))[0]!.refused).toContain("must be back");

    // Declared back by the person running it.
    file.sheets[0]!.onTheRoad = false;
    expect(await applySheets(await plan(), ids.admin)).toMatchObject([{ ok: true }]);
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } })).status).toBe("COMPLETED");
    expect((await planSettlement(await plan(), false))[0]!.refused).toBe(`still missing on it: ${NUM[1]}`);

    // The second invoice has no order. One marked noCopy is left alone.
    await invoiceAndCompare(1);
    const marked = structuredClone(file);
    marked.sheets[0]!.rows[1]!.noCopy = "its order is coming";
    expect((await ordersToCreate(marked)).map((o) => o.refused)).toEqual(["its order is coming"]);
    const wrongShop = structuredClone(file);
    wrongShop.sheets[0]!.rows[1]!.customer = "TM Elsewhere";
    expect((await ordersToCreate(wrongShop))[0]!.refused).toContain("check the number");
    const list = await ordersToCreate(file);
    expect(list.map((o) => [o.invoice, o.refused, o.total])).toEqual([[`HRE${NUM[1]}`, null, "USD 20.00"]]);
    expect(await createSheetOrders(list, admin)).toMatchObject([{ ok: true }]);
    orderIds.push((await prisma.customerOrder.findFirstOrThrow({ where: { customerId: ids.customer, source: "SAP_INVOICE" }, select: { id: true } })).id);
    expect(await ordersToCreate(file)).toEqual([]);

    expect((await planSettlement(await plan(), true, true))[0]!.refused).toContain("not added to it");
    expect(await applySheets(await plan(), ids.admin)).toMatchObject([{ ok: true }]);
    const ready = await planSettlement(await plan(), false, true);
    expect(ready[0]!.refused).toBeNull();
    const given = ready[0]!.lines.reduce((t, l) => t + Number(l.amount), 0);
    expect(given).toBeGreaterThanOrEqual(30);

    // The person who gave the cash needs a reason; the reason is kept.
    expect(await settleSheets(ready, ids.admin)).toMatchObject([{ ok: false }]);
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } })).status).toBe("COMPLETED");
    expect(await settleSheets(ready, ids.admin, WHY)).toMatchObject([{ ok: true }]);
    const done = await prisma.trip.findUniqueOrThrow({ where: { id: trip.id }, include: { settlement: { include: { lines: true, cashReturns: true } } } });
    expect([done.status, done.settlement!.settledById, done.settlement!.cashReturns.length]).toEqual(["SETTLED", ids.admin, 0]);
    expect(done.settlement!.lines.reduce((t, l) => t + Number(l.amount), 0)).toBe(given);
    expect(done.settlement!.sameUserOverrideReason).toBe(WHY);
    expect(await planSettlement(await plan(), false)).toEqual([]);
  }, 350_000);
});
