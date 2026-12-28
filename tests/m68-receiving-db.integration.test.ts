import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PortalPrincipal } from "@/lib/portal/session";

/**
 * Milestone 68 -- a customer confirms a delivery, claims on invoice lines, and the trip closes itself. The whole path
 * on a real database: portal -> delivery -> claim -> trip -> contribution, with another customer looking on.
 * OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const TAG = `M68T${Date.now().toString(36).toUpperCase()}`;
const QUALITY = "Poor Quality Product";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe.skipIf(!RUN)("M68 the customer receives an order", () => {
  const ids = { admin: "", product: "", second: "", driver: "", assistant: "", vehicle: "", batch: "" };
  const trips: string[] = [];
  const invoices: string[] = [];
  let P: PortalPrincipal;
  let O: PortalPrincipal;
  let n = 0;

  beforeAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    ids.admin = (await prisma.user.create({ data: { name: `${TAG} admin`, email: `${TAG}@example.test`.toLowerCase(), passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
    const product = (c: string) => prisma.product.create({ data: { sapItemCode: `${TAG}${c}`, itemName: `${TAG} ${c}`, unitOfMeasure: "KG" }, select: { id: true } }).then((p) => p.id);
    ids.product = await product("APPLES");
    ids.second = await product("BEANS");
    ids.driver = (await prisma.personnel.create({ data: { name: `${TAG} D`, role: "DRIVER", createdById: ids.admin }, select: { id: true } })).id;
    ids.assistant = (await prisma.personnel.create({ data: { name: `${TAG} A`, role: "DRIVER_ASSISTANT", createdById: ids.admin }, select: { id: true } })).id;
    ids.vehicle = (await prisma.vehicle.create({ data: { registrationNumber: TAG, createdById: ids.admin }, select: { id: true } })).id;
    const login = async (s: string): Promise<PortalPrincipal> => {
      const c = await prisma.customer.create({ data: { name: `${TAG} ${s}`, sapCustomerCode: `${TAG}-${s}`, currencyCode: "USD" }, select: { id: true, name: true } });
      const a = await prisma.portalAccount.create({ data: { customerId: c.id, email: `${TAG}-${s}@portal.example.test`.toLowerCase(), name: `Buyer ${s}`, status: "ACTIVE", invitedById: ids.admin }, select: { id: true, email: true, name: true } });
      return { sessionId: "s", accountId: a.id, customerId: c.id, customerName: c.name, accountName: a.name, email: a.email, pricesVisible: true };
    };
    P = await login("A");
    O = await login("B");
  });

  afterAll(async () => {
    const { prisma } = await import("@/lib/prisma");
    const customers = [P.customerId, O.customerId];
    const orders = (await prisma.customerOrder.findMany({ where: { customerId: { in: customers } }, select: { id: true } })).map((o) => o.id);
    const claims = (await prisma.invoiceClaim.findMany({ where: { customerId: { in: customers } }, select: { id: true } })).map((c) => c.id);
    await prisma.notification.deleteMany({ where: { OR: [...orders.map((id) => ({ link: `/orders/${id}` })), ...claims.map((id) => ({ link: `/invoice-claims/${id}` })), ...trips.map((id) => ({ link: `/trips/${id}` }))] } });
    await prisma.auditEvent.deleteMany({ where: { OR: [{ entityId: { in: [...orders, ...claims, ...trips] } }, { actorId: ids.admin }] } });
    await prisma.claimResolution.deleteMany({ where: { claimId: { in: claims } } });
    await prisma.invoiceClaimAttachment.deleteMany({ where: { claimId: { in: claims } } });
    await prisma.invoiceClaimLine.deleteMany({ where: { claimId: { in: claims } } });
    await prisma.invoiceClaim.deleteMany({ where: { id: { in: claims } } });
    await prisma.deliveryLine.deleteMany({ where: { dispatchLine: { dispatchRecord: { orderId: { in: orders } } } } });
    await prisma.deliveryRecord.deleteMany({ where: { dispatchRecord: { orderId: { in: orders } } } });
    await prisma.dispatchLine.deleteMany({ where: { dispatchRecord: { orderId: { in: orders } } } });
    await prisma.dispatchRecord.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: invoices } } });
    await prisma.sapInvoice.deleteMany({ where: { id: { in: invoices } } });
    if (ids.batch) await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: ids.batch } });
    await prisma.tripSettlement.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.tripCashAdvance.deleteMany({ where: { tripId: { in: trips } } });
    await prisma.trip.deleteMany({ where: { id: { in: trips } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.orderLine.deleteMany({ where: { orderId: { in: orders } } });
    await prisma.customerOrder.deleteMany({ where: { id: { in: orders } } });
    await prisma.productAlias.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.portalAuthAttempt.deleteMany({ where: { key: { in: [P.accountId, O.accountId].map((a) => `receipt:${a}`) } } });
    await prisma.portalAccount.deleteMany({ where: { customerId: { in: customers } } });
    await prisma.customer.deleteMany({ where: { id: { in: customers } } });
    await prisma.vehicle.deleteMany({ where: { id: ids.vehicle } });
    await prisma.personnel.deleteMany({ where: { id: { in: [ids.driver, ids.assistant] } } });
    await prisma.product.deleteMany({ where: { id: { in: [ids.product, ids.second] } } });
    await prisma.user.deleteMany({ where: { id: ids.admin } });
  });

  async function trip(cash = "120.00") {
    const { prisma } = await import("@/lib/prisma");
    const t = await prisma.trip.create({ data: { reference: `TRP-${TAG}-${++n}`, vehicleId: ids.vehicle, driverId: ids.driver, assistantId: ids.assistant, createdById: ids.admin, status: "DEPARTED", departedAt: new Date(), departedById: ids.admin, ...(cash ? { cashAdvances: { create: { currency: "USD", amount: cash, purpose: "FUEL", issuedById: ids.admin, receivedById: ids.driver } } } : {}) }, select: { id: true } });
    trips.push(t.id);
    return t.id;
  }

  /** An order of 10 KG at 2.00 and 5 KG at 3.00, invoiced in full and on the road. */
  async function onTheRoad(p: PortalPrincipal, tripId: string | null) {
    const { prisma } = await import("@/lib/prisma");
    const line = (lineNumber: number, productId: string, q: string, price: string) => ({ lineNumber, productId, originalProductDescription: `${TAG} wording ${lineNumber}`, requestedQuantity: q, requestedUnitCode: "KG", customerUnitPrice: price });
    const o = await prisma.customerOrder.create({ data: { reference: `ORD-${TAG}-${++n}`, customerId: p.customerId, createdById: ids.admin, source: "EMAIL", currency: "USD", status: "READY_TO_INVOICE", comparedAt: new Date(), sentToInvoicingAt: new Date(), lines: { create: [line(1, ids.product, "10", "2.00"), line(2, ids.second, "5", "3.00")] } }, select: { id: true, lines: { orderBy: { lineNumber: "asc" }, select: { id: true } } } });
    if (!ids.batch) ids.batch = (await prisma.sapInvoiceImportBatch.create({ data: { originalFileName: TAG, uploadedById: ids.admin, columnMapping: {}, totalRows: 0, importedInvoiceCount: 0, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
    const inv = await prisma.sapInvoice.create({ data: { importBatchId: ids.batch, sapDocNum: `${TAG}-${n}`, matchedCustomerId: p.customerId, currencyCode: "USD", invoiceDate: new Date("2026-12-20"), rawSourceData: {}, lines: { create: [["10", "2.00", "20.00"], ["5", "3.00", "15.00"]].map(([q, u, t], i) => ({ lineNumber: i + 1, sapItemDescription: `Item ${i + 1}`, quantityInvoiced: q!, unitOfMeasure: "KG", unitPrice: u, lineTotal: t, rawSourceData: {}, matchedOrderId: o.id, matchedOrderLineId: o.lines[i]!.id, matchStatus: "AUTO_MATCHED" as const })) } }, select: { id: true, lines: { orderBy: { lineNumber: "asc" }, select: { id: true } } } });
    invoices.push(inv.id);
    const d = await prisma.dispatchRecord.create({ data: { orderId: o.id, tripId, createdById: ids.admin, status: "DEPARTED", departedAt: new Date(), lines: { create: [{ orderLineId: o.lines[0]!.id, dispatchedQuantity: "10" }, { orderLineId: o.lines[1]!.id, dispatchedQuantity: "5" }] } }, select: { id: true, lines: { select: { id: true, orderLineId: true } } } });
    const dl = o.lines.map((l) => d.lines.find((x) => x.orderLineId === l.id)!.id);
    return { orderId: o.id, dispatchId: d.id, dl, inv: inv.lines.map((l) => l.id), orderLines: o.lines.map((l) => l.id) };
  }

  it("shows the invoice against the order to its own customer only, and nothing about prices when they are switched off", async () => {
    const { loadReceiving, deliveriesToConfirm, confirmDelivery, claimOnInvoice } = await import("@/lib/portal/receiving");
    const a = await onTheRoad(P, null);
    const r = (await loadReceiving(P, a.orderId))!;
    expect(r.comparison).toMatchObject({ summary: { orderValue: "35.00", invoiceValue: "35.00" } });
    expect(r.toConfirm[0]!.lines.map((l) => [l.max, l.price])).toEqual([["10", "2"], ["5", "3"]]);
    expect((await deliveriesToConfirm(P)).map((d) => d.orderId)).toContain(a.orderId);

    const hidden = (await loadReceiving({ ...P, pricesVisible: false }, a.orderId))!;
    expect(hidden.comparison!.summary).toBeNull();
    expect(JSON.stringify(hidden)).not.toMatch(/"(price|orderPrice|invoicePrice|orderValue)":"/);

    expect(await loadReceiving(O, a.orderId)).toBeNull();
    expect((await deliveriesToConfirm(O)).map((d) => d.orderId)).not.toContain(a.orderId);
    expect(await confirmDelivery(O, a.orderId, a.dispatchId, { lines: a.dl.map((dispatchLineId) => ({ dispatchLineId, problemQuantity: "0" })) })).toMatchObject({ ok: false, status: 404 });
    expect(await claimOnInvoice(O, a.orderId, { key: "abcdefgh1", lines: [] })).toMatchObject({ ok: false, status: 404 });
    // Nothing to claim before the goods are confirmed.
    expect(await claimOnInvoice(P, a.orderId, { key: "abcdefgh2", lines: [] })).toMatchObject({ ok: false, status: 409 });
  });

  it("closes the trip when the last customer confirms, once, with the cash as a provisional cost", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { confirmDelivery } = await import("@/lib/portal/receiving");
    const { loadContribution } = await import("@/lib/contribution/queries");
    const t = await trip();
    const a = await onTheRoad(P, t);
    const b = await onTheRoad(O, t);
    const all = (x: typeof a) => ({ receivedBy: "Rudo", lines: x.dl.map((dispatchLineId) => ({ dispatchLineId, problemQuantity: "0" })) });
    // Every line must be answered for.
    expect(await confirmDelivery(P, a.orderId, a.dispatchId, { lines: [{ dispatchLineId: a.dl[0]!, problemQuantity: "0" }] })).toMatchObject({ ok: false, status: 409 });
    expect(await confirmDelivery(P, a.orderId, a.dispatchId, all(a))).toMatchObject({ ok: true, repeated: false, claims: [], trip: { state: "WAITING", deliveriesLeft: 1 } });
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: t } })).status).toBe("DEPARTED");
    expect(await confirmDelivery(P, a.orderId, a.dispatchId, all(a))).toMatchObject({ ok: true, repeated: true });

    // The second customer clicks twice at once: one delivery, one settlement.
    const twice = await Promise.all([confirmDelivery(O, b.orderId, b.dispatchId, all(b)), confirmDelivery(O, b.orderId, b.dispatchId, all(b))]);
    expect(twice.filter((r) => r.ok && !r.repeated)).toHaveLength(1);
    const closed = await prisma.trip.findUniqueOrThrow({ where: { id: t }, select: { status: true, returnedAt: true, settlement: { select: { notes: true, settledBy: { select: { name: true } }, lines: true } } } });
    expect(closed).toMatchObject({ status: "SETTLED", settlement: { settledBy: { name: "Customer portal" }, lines: [] } });
    expect(closed.returnedAt).not.toBeNull();
    const record = await prisma.deliveryRecord.findUniqueOrThrow({ where: { dispatchRecordId: a.dispatchId } });
    expect(record).toMatchObject({ outcome: "ACCEPTED_IN_FULL", recipientName: "Rudo", confirmedByPortalAccountId: P.accountId });
    const [c] = (await loadContribution([t])).trips;
    expect(c).toMatchObject({ tripCost: "120.00", basis: "PROVISIONAL", settledWithoutSpend: true });
    expect(await prisma.notification.count({ where: { userId: ids.admin, link: `/trips/${t}`, type: "TRIP_CLOSED_BY_CUSTOMER" } })).toBe(1);
  });

  it("turns refused goods and a wrong price into claims on the exact lines, and holds the trip until they are decided", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { confirmDelivery, loadReceiving, addClaimPhoto } = await import("@/lib/portal/receiving");
    const { tryCloseTripsOfClaim } = await import("@/lib/trips/auto-close");
    const { computeClaimFinancialSummary } = await import("@/lib/invoice-claims/financial");
    const t = await trip();
    const a = await onTheRoad(P, t);
    const send = (over: object = {}) => confirmDelivery(P, a.orderId, a.dispatchId, { lines: [{ dispatchLineId: a.dl[0]!, problemQuantity: "4", reason: QUALITY, note: "Soft", expectedPrice: "1.50", ...over }, { dispatchLineId: a.dl[1]!, problemQuantity: "0" }] });
    // A price that is not lower undoes everything: no delivery is left behind.
    expect(await send({ expectedPrice: "2.00" })).toMatchObject({ ok: false, status: 400 });
    expect(await prisma.deliveryRecord.count({ where: { dispatchRecordId: a.dispatchId } })).toBe(0);

    const r = await send();
    expect(r).toMatchObject({ ok: true, trip: { state: "HELD" } });
    if (!r.ok) return;
    expect(r.targets).toHaveLength(2);
    const claims = await prisma.invoiceClaim.findMany({ where: { orderId: a.orderId }, select: { id: true, category: true, status: true, reportedByPortalAccountId: true, sapInvoiceId: true, deliveryRecordId: true, lines: { select: { orderLineId: true, sapInvoiceLineId: true, rejectedQuantity: true, disputedAmount: true, evidenceNotes: true, reasonCategory: true } } } });
    const goods = claims.find((c) => c.deliveryRecordId)!;
    const price = claims.find((c) => !c.deliveryRecordId)!;
    expect(goods).toMatchObject({ status: "OPEN", reportedByPortalAccountId: P.accountId, lines: [{ orderLineId: a.orderLines[0], reasonCategory: "QUALITY_ISSUE", evidenceNotes: "Customer: Soft" }] });
    // 6 kg were kept, charged 2.00 and expected 1.50: 3.00. The refused 4 kg are not claimed twice.
    expect(price).toMatchObject({ category: "PRICING_DISPUTE", lines: [{ sapInvoiceLineId: a.inv[0] }] });
    expect(Number(price.lines[0]!.disputedAmount)).toBe(3);
    expect(await computeClaimFinancialSummary(goods.id)).toMatchObject({ claimedValue: "8.0000", approvedCreditExposure: "0.0000" });

    const view = (await loadReceiving(P, a.orderId))!;
    expect(view.claims).toHaveLength(2);
    expect(view.claimable.find((l) => l.key === a.inv[0])).toMatchObject({ max: "6", canClaimPrice: false });
    expect(await addClaimPhoto(O, a.orderId, goods.id, null, { bytes: Buffer.from("x"), fileName: "a.jpg", mimeType: "image/jpeg" })).toMatchObject({ ok: false, status: 404 });
    expect(await addClaimPhoto(P, a.orderId, goods.id, null, { bytes: Buffer.from("<html>"), fileName: "a.jpg", mimeType: "image/jpeg" })).toMatchObject({ ok: false, status: 415 });
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    expect(await addClaimPhoto(P, a.orderId, goods.id, null, { bytes: png, fileName: "a.png", mimeType: "image/png" })).toEqual({ ok: true });

    expect((await prisma.trip.findUniqueOrThrow({ where: { id: t } })).status).toBe("COMPLETED");
    await prisma.invoiceClaim.update({ where: { id: goods.id }, data: { status: "RESOLVED" } });
    await tryCloseTripsOfClaim(goods.id, ids.admin);
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: t } })).status).toBe("COMPLETED");
    await prisma.invoiceClaim.update({ where: { id: price.id }, data: { status: "REJECTED" } });
    await tryCloseTripsOfClaim(price.id, ids.admin);
    // The administrator who issued the cash triggered it, but did not settle it.
    expect(await prisma.trip.findUniqueOrThrow({ where: { id: t }, select: { status: true, settlement: { select: { settledBy: { select: { name: true } } } } } })).toMatchObject({ status: "SETTLED", settlement: { settledBy: { name: "Customer portal" } } });
  });

  it("claims after the delivery: once per submission, never more than is left, and leaves a staff-run trip alone", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { recordDelivery } = await import("@/lib/fulfilment/delivery");
    const { closeTripAfterCustomerConfirmation } = await import("@/lib/trips/auto-close");
    const { claimOnInvoice } = await import("@/lib/portal/receiving");
    const t = await trip("");
    const a = await onTheRoad(P, t);
    await recordDelivery(a.dispatchId, ids.admin, { lines: [{ dispatchLineId: a.dl[0]!, acceptedQuantity: "10", rejectedQuantity: "0" }, { dispatchLineId: a.dl[1]!, acceptedQuantity: "4", rejectedQuantity: "1", rejectionReason: QUALITY }] }, {});
    expect(await closeTripAfterCustomerConfirmation(t, ids.admin)).toEqual({ state: "NOT_APPLICABLE" });

    const input = { key: "submission-0001", lines: [{ invoiceLineId: a.inv[1]!, problemQuantity: "2", reason: QUALITY, note: "Found later" }] };
    const [x, y] = await Promise.all([claimOnInvoice(P, a.orderId, input), claimOnInvoice(P, a.orderId, input)]);
    expect([x.ok && x.repeated, y.ok && y.repeated].sort()).toEqual([false, true]);
    expect(await prisma.invoiceClaim.count({ where: { orderId: a.orderId, submissionKey: { not: null } } })).toBe(1);
    // 5 invoiced - 1 refused at the door - 2 claimed = 2 left.
    expect(await claimOnInvoice(P, a.orderId, { key: "submission-0002", lines: [{ invoiceLineId: a.inv[1]!, problemQuantity: "3", reason: QUALITY }] })).toMatchObject({ ok: false, status: 400, message: expect.stringContaining("more than 2") });
    expect(await claimOnInvoice(P, a.orderId, { key: "submission-0003", lines: [] })).toMatchObject({ ok: false, status: 400 });
    expect((await prisma.deliveryRecord.findUniqueOrThrow({ where: { dispatchRecordId: a.dispatchId } })).confirmedByCustomerAt).not.toBeNull();
    // Another order's invoice line cannot be slipped in.
    const other = await onTheRoad(P, null);
    expect(await claimOnInvoice(P, a.orderId, { key: "submission-0004", lines: [{ invoiceLineId: other.inv[0]!, problemQuantity: "1", reason: QUALITY }] })).toMatchObject({ ok: false, status: 409 });
  });

  it("stays manual when the setting is off", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { confirmDelivery } = await import("@/lib/portal/receiving");
    const store = await import("@/lib/admin/settings-store");
    const spy = vi.spyOn(store, "getSettingValues").mockResolvedValue({ ...(await store.getSettingValues()), "trips.closeOnCustomerConfirmation": 0 });
    const t = await trip();
    const a = await onTheRoad(P, t);
    expect(await confirmDelivery(P, a.orderId, a.dispatchId, { lines: a.dl.map((dispatchLineId) => ({ dispatchLineId, problemQuantity: "0" })) })).toMatchObject({ ok: true, trip: { state: "NOT_APPLICABLE" } });
    spy.mockRestore();
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: t } })).status).toBe("DEPARTED");
  });

  it("remembers the SAP product a person chose for a line that had none, for this customer, and not a change of mind", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { updateOrderLine } = await import("@/lib/order-editing");
    const wording = `${TAG} strange wording`;
    const o = await prisma.customerOrder.create({ data: { reference: `ORD-${TAG}-L`, customerId: P.customerId, createdById: ids.admin, source: "EMAIL", currency: "USD", status: "RECEIVED", lines: { create: [{ lineNumber: 1, originalProductDescription: wording, requestedQuantity: "1", requestedUnitCode: "KG" }, { lineNumber: 2, productId: ids.product, originalProductDescription: `${TAG} apples`, requestedQuantity: "1", requestedUnitCode: "KG" }] } }, select: { id: true, lines: { orderBy: { lineNumber: "asc" }, select: { id: true } } } });
    const aliases = () => prisma.productAlias.findMany({ where: { customerId: P.customerId }, select: { rawText: true, productId: true } });
    expect(await updateOrderLine(o.id, o.lines[0]!.id, { productId: ids.product }, ids.admin)).toEqual({ ok: true });
    expect(await aliases()).toEqual([{ rawText: wording, productId: ids.product }]);
    // The memory was wrong: choosing again corrects it.
    await updateOrderLine(o.id, o.lines[0]!.id, { productId: ids.second }, ids.admin);
    expect(await aliases()).toEqual([{ rawText: wording, productId: ids.second }]);
    // A good product swapped for another says nothing about the wording.
    await updateOrderLine(o.id, o.lines[1]!.id, { productId: ids.second }, ids.admin);
    expect(await aliases()).toHaveLength(1);
  });
});
