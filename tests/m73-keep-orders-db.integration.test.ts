import { describe, expect, it, vi } from "vitest";

/**
 * Milestone 73 -- delete every order but the kept ones, run for real on whatever the database holds plus a full set of
 * linked records, then rolled back. OFF BY DEFAULT: RUN_DB_INTEGRATION_TESTS=1 (never against production).
 */
const ROLLBACK = new Error("rollback");
const RUN = Boolean(process.env.DATABASE_URL) && process.env.RUN_DB_INTEGRATION_TESTS === "1";
const T = `M73T${Date.now().toString(36).toUpperCase()}`;
vi.setConfig({ testTimeout: 180_000 });

describe.skipIf(!RUN)("M73 keep only these orders", () => {
  it("removes the others with all that hangs on them, and leaves the kept order and shared records whole", async () => {
    const { prisma } = await import("@/lib/prisma");
    const { applyKeepOrders, countsOf, readKeepOrders } = await import("@/lib/reset/keep-orders");
    await expect(
      prisma.$transaction(async (tx) => {
        const admin = (await tx.user.create({ data: { name: T, email: `${T}@example.test`.toLowerCase(), passwordHash: "x", role: "ADMINISTRATOR" }, select: { id: true } })).id;
        const customerId = (await tx.customer.create({ data: { name: T, sapCustomerCode: T }, select: { id: true } })).id;
        const productId = (await tx.product.create({ data: { sapItemCode: T, itemName: T, unitOfMeasure: "KG" }, select: { id: true } })).id;
        const accountId = (await tx.portalAccount.create({ data: { customerId, email: `${T}@portal.example.test`.toLowerCase(), name: "Buyer", status: "ACTIVE", invitedById: admin }, select: { id: true } })).id;
        const person = (role: "DRIVER" | "DRIVER_ASSISTANT") => tx.personnel.create({ data: { name: `${T} ${role}`, role, createdById: admin }, select: { id: true } }).then((p) => p.id);
        const [driverId, assistantId] = [await person("DRIVER"), await person("DRIVER_ASSISTANT")];
        const vehicleId = (await tx.vehicle.create({ data: { registrationNumber: T, createdById: admin }, select: { id: true } })).id;
        const batch = (await tx.sapInvoiceImportBatch.create({ data: { originalFileName: T, uploadedById: admin, columnMapping: {}, totalRows: 0, importedInvoiceCount: 0, importedLineCount: 0, duplicateRowCount: 0, invalidRowCount: 0 }, select: { id: true } })).id;
        const trip = (n: number) => tx.trip.create({ data: { reference: `TRP-${T}-${n}`, vehicleId, driverId, assistantId, createdById: admin, status: "DEPARTED", departedAt: new Date(), cashAdvances: { create: { currency: "USD", amount: "20", purpose: "FUEL", issuedById: admin, receivedById: driverId } } }, select: { id: true } }).then((t) => t.id);
        const [shared, alone] = [await trip(1), await trip(2)];

        const full = async (hex: string, createdAt: Date, tripId: string) => {
          const reference = `ORD-20410101-${hex}`;
          const o = await tx.customerOrder.create({ data: { reference, customerId, createdById: admin, createdAt, source: "EMAIL", currency: "USD", status: "READY_TO_INVOICE", comparedAt: createdAt, sentToInvoicingAt: createdAt, lines: { create: [{ lineNumber: 1, productId, originalProductDescription: "x", requestedQuantity: "10", requestedUnitCode: "KG", customerUnitPrice: "2" }] } }, select: { id: true, lines: { select: { id: true } } } });
          const orderLineId = o.lines[0]!.id;
          const difference = await tx.orderLineInvoiceDifference.create({ data: { orderId: o.id, orderLineId, invoicedQuantity: "6", reason: "NOT_AVAILABLE_AT_INVOICING", createdById: admin }, select: { id: true } });
          await tx.unfulfilledDemand.create({ data: { source: "INVOICE_COMPARISON", invoiceDifferenceId: difference.id, orderId: o.id, orderLineId, customerId, productDescriptionSnapshot: "x", requestedQuantity: "10", foundQuantity: "6", unavailableQuantity: "4", confirmedLostQuantity: "4" } });
          const invoice = await tx.sapInvoice.create({ data: { importBatchId: batch, sapDocNum: `${T}-${hex}`, matchedCustomerId: customerId, assignedOrderId: o.id, matchedOrderId: o.id, reconciliationStatus: "MATCHED", currencyCode: "USD", invoiceDate: createdAt, rawSourceData: {}, lines: { create: [{ lineNumber: 1, sapItemDescription: "x", quantityInvoiced: "6", rawSourceData: {}, matchedOrderId: o.id, matchedOrderLineId: orderLineId, matchStatus: "AUTO_MATCHED" }] } }, select: { id: true } });
          const dispatch = await tx.dispatchRecord.create({ data: { orderId: o.id, tripId, createdById: admin, status: "DEPARTED", departedAt: createdAt, lines: { create: [{ orderLineId, dispatchedQuantity: "6" }] } }, select: { id: true } });
          await tx.portalDraft.create({ data: { accountId, customerId, submittedOrderId: o.id, submittedAt: createdAt } });
          for (const link of [`/orders/${o.id}`, `/orders/${o.id}?tab=lines`]) await tx.notification.create({ data: { userId: admin, type: "TRIP_HELD_OPEN", title: T, message: "x", link } });
          return { id: o.id, reference, invoice: invoice.id, dispatch: dispatch.id };
        };
        const old = await full("0000000A", new Date("2041-01-01T08:00:00Z"), shared);
        const old2 = await full("0000000B", new Date("2041-01-01T09:00:00Z"), alone);
        const keep = await full("0000000C", new Date("2041-01-01T10:00:00Z"), shared);
        const newer = await full("0000000D", new Date("2041-01-01T11:00:00Z"), alone);

        expect((await readKeepOrders(tx, { keep: [keep.reference, "ORD-20410101-FFFFFFFF"] })).missing).toEqual(["ORD-20410101-FFFFFFFF"]);

        const stays = async () => ({ customers: await tx.customer.count(), products: await tx.product.count(), users: await tx.user.count(), logins: await tx.portalAccount.count(), quotations: await tx.quotation.count(), messages: await tx.messageIntake.count(), credits: await tx.creditNote.count(), sap: await tx.sapInvoice.count({ where: { source: { not: "SALESFLOW_RECORD" } } }) });
        const before = await stays();
        const orders = await tx.customerOrder.count();
        const read = await readKeepOrders(tx, { keep: [keep.reference] });
        expect(read.newer.map((o) => o.reference)).toEqual([newer.reference]);
        expect(read.rows.customerOrder).toHaveLength(orders - 1);
        expect(read.tripsKept).toEqual([`TRP-${T}-1`]);
        expect(read.rows.trip.map((t) => t.id)).toContain(alone);
        await applyKeepOrders(tx, read, admin);
        console.log("removed", JSON.stringify(Object.fromEntries(Object.entries(countsOf(read.rows)).filter(([, n]) => n > 0))));

        expect((await tx.customerOrder.findMany({ select: { reference: true } })).map((o) => o.reference)).toEqual([keep.reference]);
        expect(await stays()).toEqual(before);
        // The kept order still has everything.
        expect(await tx.orderLine.count()).toBe(1);
        expect(await tx.orderLineInvoiceDifference.count()).toBe(1);
        expect(await tx.unfulfilledDemand.count()).toBe(1);
        expect(await tx.portalDraft.count({ where: { submittedOrderId: keep.id } })).toBe(1);
        expect(await tx.notification.count({ where: { title: T } })).toBe(2);
        expect(await tx.sapInvoice.findUniqueOrThrow({ where: { id: keep.invoice }, include: { lines: true } })).toMatchObject({ assignedOrderId: keep.id, reconciliationStatus: "MATCHED", lines: [{ matchedOrderId: keep.id, matchStatus: "AUTO_MATCHED" }] });
        // The shared trip stays with only the kept order on it; the other trip is gone with its cash.
        expect((await tx.dispatchRecord.findMany({ where: { tripId: shared }, select: { id: true } })).map((d) => d.id)).toEqual([keep.dispatch]);
        expect(await tx.trip.count({ where: { id: alone } })).toBe(0);
        expect(await tx.tripCashAdvance.count({ where: { tripId: alone } })).toBe(0);
        // SAP invoices of deleted orders stay, open for matching.
        for (const x of [old, old2, newer]) expect(await tx.sapInvoice.findUniqueOrThrow({ where: { id: x.invoice }, include: { lines: true } })).toMatchObject({ assignedOrderId: null, matchedOrderId: null, reconciliationStatus: "UNMATCHED", lines: [{ matchedOrderId: null, matchedOrderLineId: null, matchStatus: "UNMATCHED" }] });
        expect(await tx.auditEvent.count({ where: { action: "ORDERS_DELETED_EXCEPT", actorId: admin } })).toBe(1);
        expect((await readKeepOrders(tx, { keep: [keep.reference] })).rows.customerOrder).toEqual([]);
        throw ROLLBACK;
      }, { timeout: 170_000, maxWait: 20_000 })
    ).rejects.toBe(ROLLBACK);
  });
});
