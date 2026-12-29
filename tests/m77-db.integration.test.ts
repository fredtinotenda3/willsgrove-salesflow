import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";

/**
 * Milestone 77 on the database: invoices put on the wrong order are taken off it, a box invoiced for kilograms ordered
 * counts its kilograms from the comparison to the dispatch, and an invoice can be moved from the screen's function. Synthetic data. OFF BY DEFAULT.
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M77T${Date.now().toString(36).toUpperCase()}`;
process.env.STORAGE_DRIVER = "local";
process.env.STORAGE_LOCAL_DIR = process.env.STORAGE_LOCAL_DIR || mkdtempSync(join(tmpdir(), "m77-"));
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-only-secret";
const N = String(Date.now()).slice(-6);
const num = (i: number) => `7${N}${i}`;
const PLATE = `${TAG}V`;

type Inv = { number: string; po: string; rows: [code: string, name: string, qty: string, unit: string, price: string][] };
async function pdf(invoices: Inv[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Courier);
  for (const inv of invoices) {
    const sum = inv.rows.reduce((s, r) => s + Number(r[2]) * Number(r[4]), 0).toFixed(2);
    const lines = [
      "                                                  FISCAL TAX INVOICE",
      `Number : ${inv.number}`, "Date : 28/12/2026", `Reference : ${inv.po}`, `Customer Code : ${TAG}-C`, "Customer Name : Test Shop",
      "Line   Item              Description                Quantity     Unit    Price      Discount       VAT             Total",
      ...inv.rows.map(([code, name, q, unit, price], i) => `   ${i + 1}    ${TAG}${code}    ${name.padEnd(34)} ${q}     ${unit}      ${price}       0.00        0.00      ${(Number(q) * Number(price)).toFixed(2)}`),
      "Received in Good Order", `Sub Total   USD ${sum}`, "Discount   USD 0.00", "VAT Total   USD 0.00", `Total       USD ${sum}`,
    ];
    const page = doc.addPage([842, 595]);
    lines.forEach((l, i) => page.drawText(l, { x: 20, y: 570 - i * 14, size: 7, font }));
  }
  return Buffer.from(await doc.save());
}

describe.skipIf(!RUN)("M77 on the database", () => {
  const ids = { admin: "", customer: "", location: "" };
  const refs: string[] = [];
  const orderIds: string[] = [];
  const actor = () => ({ id: ids.admin, role: "ADMINISTRATOR" });
  // A fruit nobody sells, so the catalogue already in the database has no say.
  const F = `Zq${[...N].map((d) => "bcdfghjklm"[Number(d)]).join("")}on`;
  const box = ["BX", `${F}s Mk4 18Kg Box`, "1.00", "BOX", "36.00"] as Inv["rows"][number];
  const pack = ["PK", `${F}s 2Kg Net`, "10.00", "PKT", "1.90"] as Inv["rows"][number];

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const { generateOrderReference } = await import("@/lib/orders");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG.toLowerCase()}@example.test`, passwordHash: "x", role: "ADMINISTRATOR" } })).id;
    ids.customer = (await prisma.customer.create({ data: { name: `${TAG} Shops`, sapCustomerCode: `${TAG}-C`, currencyCode: "USD" } })).id;
    ids.location = (await prisma.customerLocation.create({ data: { customerId: ids.customer, label: `${TAG}town`, addressLine1: "1 Test Road" } })).id;
    const product = async (code: string, itemName: string, unitOfMeasure: string) => (await prisma.product.create({ data: { sapItemCode: `${TAG}${code}`, itemName, unitOfMeasure, category: "Fruits" } })).id;
    const kg = await product("KG", `${F} Per Kg`, "KG");
    await product("BX", box[1], "BOX");
    const net = await product("PK", pack[1], "NET");
    const other = await product("OT", `${F} Red 500G Pnt`, "PNT");
    for (const i of [0, 1]) {
      const line = (lineNumber: number, wording: string, productId: string, qty: string, unit: string, price: string) => ({ lineNumber, originalProductDescription: wording, productId, requestedQuantity: qty, requestedUnitCode: unit, customerUnitPrice: price });
      const o = await prisma.customerOrder.create({ data: { reference: generateOrderReference(), customerPoReference: `${TAG}-PO${i}`, customerId: ids.customer, customerLocationId: ids.location, createdById: ids.admin, source: "MANUAL", status: "READY_TO_INVOICE", currency: "USD", sentToInvoicingAt: new Date(), lines: { create: [line(1, `${F} P/KG`, kg, "18", "KG", "2.00"), line(2, `${F} 2KG`, net, "10", "NET", "1.90"), line(3, `${F} RED 500G`, other, "4", "EA", "1.00")] } } });
      orderIds.push(o.id);
      refs.push(o.reference);
    }
    const { uploadInvoiceDocument, verifyInvoiceDocument } = await import("@/lib/invoice-documents/service");
    const u = await uploadInvoiceDocument({ buffer: await pdf([
      { number: `HRE${num(0)}`, po: `${TAG}-PO0`, rows: [box, pack] },
      { number: `HRE${num(1)}`, po: "NOT-OURS", rows: [["OT", `${F} Red 500G Pnt`, "4.00", "PNT", "1.00"]] },
    ]), name: "route.pdf" }, actor(), null);
    if (!u.ok || u.ids.length !== 2) throw new Error("upload");
    // A person verified both on the first order; the second belongs to a PO that is not in SalesFlow.
    for (const d of await prisma.invoiceDocument.findMany({ where: { id: { in: u.ids } }, select: { id: true, extraction: true } })) {
      const r = await verifyInvoiceDocument(d.id, { reading: (d.extraction as { reading: unknown }).reading, orderId: orderIds[0]!, acknowledgeMismatches: false, note: null }, actor());
      if (!r.ok) throw new Error(r.message);
    }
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
    await prisma.product.deleteMany({ where: { sapItemCode: { startsWith: TAG } } });
    await prisma.customerLocation.deleteMany({ where: { id: ids.location } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  const invoice = async (i: number) => (await import("@/lib/prisma")).prisma.sapInvoice.findFirstOrThrow({ where: { sapDocNum: `HRE${num(i)}` }, select: { id: true, assignedOrderId: true, lines: { select: { matchStatus: true, matchNote: true, matchedOrderLineId: true } } } });
  const file = async () => (await import("@/lib/invoice-first/route-batch-core")).routeFileSchema.parse({ invoices: [{ invoice: num(0), customer: "Test Shop" }, { invoice: num(1), customer: "Test Shop", unlink: "its PO is another order" }] });

  it("verifying already links the box to the per-kg line, with the kilograms said", async () => {
    const inv = await invoice(0);
    expect(inv.lines.every((l) => l.matchStatus === "AUTO_MATCHED")).toBe(true);
    expect(inv.lines.map((l) => l.matchNote).join(" ")).toContain("1 box of 18 kg = 18 KG");
  });

  it("an invoice verified before this milestone is matched again, the wrong one comes off, and the true shortage is recorded", async () => {
    const { prisma } = await import("@/lib/prisma");
    // As it was left by the earlier version: the box unmatched.
    const before = await invoice(0);
    await prisma.sapInvoiceLine.updateMany({ where: { sapInvoiceId: before.id, matchNote: { contains: "box of" } }, data: { matchStatus: "UNMATCHED", matchedOrderId: null, matchedOrderLineId: null, matchNote: null } });
    const { planRoute, applyRoute } = await import("@/lib/invoice-first/route-batch");
    const plan = await planRoute(await file());
    expect(plan.invoices.map((i) => i.action)).toEqual(["DONE", "MOVE"]);
    expect(plan.orders).toHaveLength(1);
    expect(plan.orders[0]!.preview).toMatchObject({ shortLines: 1, short: "4.00", extras: [], over: [] });
    expect(plan.orders[0]!.preview.paired).toHaveLength(1);
    const results = await applyRoute(plan, actor(), "Confirmed not available.", () => {});
    expect(results.map((r) => r.ok), JSON.stringify(results)).toEqual([true, true]);
    expect(results.at(-1)!.message).toContain("1 short line(s) recorded as lost sales");
    expect((await invoice(1)).assignedOrderId).toBeNull();
    expect((await prisma.unfulfilledDemand.findMany({ where: { orderId: orderIds[0]! } })).map((d) => d.confirmedLostQuantity?.toString())).toEqual(["4"]);
    // Nothing left to do the second time.
    expect((await planRoute(await file())).orders).toEqual([]);
  });

  it("the truck may take the 18 kg, not 1", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { dispatchableLines } = await import("@/lib/trips/plan");
    const lines = await prisma.orderLine.findMany({ where: { orderId: orderIds[0]! }, orderBy: { lineNumber: "asc" }, select: { id: true } });
    const q = await dispatchableLines(prisma as never, lines.map((l) => l.id));
    expect(lines.map((l) => q.get(l.id)?.toString() ?? null)).toEqual(["18", "10", null]);
  });

  it("an invoice is moved to its order from the screen, never off or onto a compared one", async () => {
    const { setInvoiceOrder } = await import("@/lib/invoice-reconciliation/manual-actions");
    const { prisma } = await import("@/lib/prisma");
    const [a, b] = [await invoice(0), await invoice(1)];
    expect(await setInvoiceOrder(a.id, orderIds[1]!, "wrong order", actor())).toMatchObject({ ok: false, status: 409 });
    expect(await setInvoiceOrder(b.id, orderIds[0]!, "wrong order", actor())).toMatchObject({ ok: false, status: 409 });
    expect(await setInvoiceOrder(b.id, orderIds[1]!, "no", actor())).toMatchObject({ ok: false, status: 400 });
    expect(await setInvoiceOrder(b.id, orderIds[1]!, "it is this order", { id: ids.admin, role: "SALESPERSON" })).toMatchObject({ ok: expect.any(Boolean) });
    expect((await invoice(1)).assignedOrderId).toBe(orderIds[1]);
    expect(await prisma.auditEvent.count({ where: { entityId: b.id, action: "SAP_INVOICE_ORDER_CHANGED" } })).toBe(2);
  });
});
