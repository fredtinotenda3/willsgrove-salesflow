/**
 * Test helpers for the invoice-before-dispatch rule (lib/fulfilment/dispatch.ts refuses goods that are not
 * invoiced yet). Fixtures that need dispatched goods invoice them first, exactly as staff must, and remove those
 * invoices -- and the trips dispatching creates -- when they clean up. Only for DB integration tests.
 */

type Line = { orderLineId: string; quantity: string; unitPrice?: string };

/** Records a SalesFlow invoice for the given picked quantities so they can be dispatched. Throws if refused. */
export async function invoiceBeforeDispatch(orderId: string, actorId: string, lines: Line[], invoiceDate = "2026-11-02"): Promise<string> {
  const { recordNativeInvoice } = await import("@/lib/invoice-recording/record-native-invoice");
  const result = await recordNativeInvoice(orderId, actorId, {
    invoiceDate,
    lines: lines.map((l) => ({ orderLineId: l.orderLineId, quantityInvoiced: l.quantity, unitPrice: l.unitPrice ?? "1.0000" })),
  });
  if (!result.ok) throw new Error(`invoiceBeforeDispatch: ${result.message}`);
  return result.id;
}

/** Removes every invoice with a line matched to these orders (lines, invoice, then its import batch). */
export async function removeInvoicesForOrders(orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  const { prisma } = await import("@/lib/prisma");
  const invoices = await prisma.sapInvoice.findMany({
    where: { OR: [{ matchedOrderId: { in: orderIds } }, { lines: { some: { matchedOrderId: { in: orderIds } } } }] },
    select: { id: true, importBatchId: true },
  });
  const ids = invoices.map((i) => i.id);
  await prisma.sapInvoiceLine.deleteMany({ where: { sapInvoiceId: { in: ids } } });
  await prisma.sapInvoice.deleteMany({ where: { id: { in: ids } } });
  await prisma.sapInvoiceImportBatch.deleteMany({ where: { id: { in: invoices.map((i) => i.importBatchId) }, invoices: { none: {} } } });
}

/** Removes the trips dispatching created for these drivers, so the people and vehicles can be deleted. */
export async function removeTripsForDrivers(driverIds: string[]): Promise<void> {
  if (driverIds.length === 0) return;
  const { prisma } = await import("@/lib/prisma");
  const tripIds = (await prisma.trip.findMany({ where: { driverId: { in: driverIds } }, select: { id: true } })).map((t) => t.id);
  await prisma.dispatchRecord.updateMany({ where: { tripId: { in: tripIds } }, data: { tripId: null } });
  await prisma.tripStop.deleteMany({ where: { tripId: { in: tripIds } } });
  await prisma.tripCostLine.deleteMany({ where: { tripId: { in: tripIds } } });
  await prisma.trip.deleteMany({ where: { id: { in: tripIds } } });
}

/** Removes claims raised against these orders (including those opened automatically by a rejected delivery). */
export async function removeClaimsForOrders(orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  const { prisma } = await import("@/lib/prisma");
  const claimIds = (
    await prisma.invoiceClaim.findMany({
      where: { OR: [{ orderId: { in: orderIds } }, { deliveryRecord: { dispatchRecord: { orderId: { in: orderIds } } } }] },
      select: { id: true },
    })
  ).map((c) => c.id);
  if (claimIds.length === 0) return;
  await prisma.invoiceClaimAttachment.deleteMany({ where: { claimId: { in: claimIds } } });
  await prisma.claimResolution.deleteMany({ where: { claimId: { in: claimIds } } });
  await prisma.invoiceClaimLine.deleteMany({ where: { claimId: { in: claimIds } } });
  await prisma.invoiceClaim.deleteMany({ where: { id: { in: claimIds } } });
}
