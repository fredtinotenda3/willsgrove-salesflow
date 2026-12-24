-- Milestone 51: why invoiced quantities differ from picked ones; the order a verifier assigned an invoice to; who
-- recorded an invoice as cancelled in SAP. Additive only. The one data change copies the order chosen at
-- verification (already in the M50 audit record) onto invoices verified before this migration.

CREATE TYPE "InvoiceDifferenceReason" AS ENUM ('AWAITING_FURTHER_INVOICE', 'CUSTOMER_REDUCED_AT_INVOICING', 'CUSTOMER_CANCELLED', 'NOT_AVAILABLE_AT_INVOICING', 'SUBSTITUTED_ON_INVOICE', 'OMITTED_FROM_INVOICE', 'INVOICING_CORRECTION', 'ORDER_ENTRY_ERROR', 'OTHER');

CREATE TABLE "OrderLineInvoiceDifference" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "reason" "InvoiceDifferenceReason" NOT NULL,
    "note" TEXT,
    "pickedQuantity" DECIMAL(18,4),
    "invoicedQuantity" DECIMAL(18,4) NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrderLineInvoiceDifference_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OrderLineInvoiceDifference_orderId_idx" ON "OrderLineInvoiceDifference"("orderId");
CREATE INDEX "OrderLineInvoiceDifference_orderLineId_createdAt_idx" ON "OrderLineInvoiceDifference"("orderLineId", "createdAt");
ALTER TABLE "OrderLineInvoiceDifference" ADD CONSTRAINT "OrderLineInvoiceDifference_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "CustomerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderLineInvoiceDifference" ADD CONSTRAINT "OrderLineInvoiceDifference_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "OrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderLineInvoiceDifference" ADD CONSTRAINT "OrderLineInvoiceDifference_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SapInvoice"
    ADD COLUMN "assignedOrderId" TEXT,
    ADD COLUMN "cancelledById" TEXT,
    ADD COLUMN "cancelledAt" TIMESTAMPTZ(6);
CREATE INDEX "SapInvoice_assignedOrderId_idx" ON "SapInvoice"("assignedOrderId");
ALTER TABLE "SapInvoice" ADD CONSTRAINT "SapInvoice_assignedOrderId_fkey" FOREIGN KEY ("assignedOrderId") REFERENCES "CustomerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SapInvoice" ADD CONSTRAINT "SapInvoice_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Invoices verified under M50: the chosen order is in the verification audit record.
UPDATE "SapInvoice" si
SET "assignedOrderId" = ae."afterData"->>'orderId'
FROM "AuditEvent" ae
WHERE ae."action" = 'SAP_INVOICE_DOCUMENT_VERIFIED'
  AND ae."entityId" = si."id"
  AND si."assignedOrderId" IS NULL
  AND ae."afterData"->>'orderId' IS NOT NULL
  AND EXISTS (SELECT 1 FROM "CustomerOrder" co WHERE co."id" = ae."afterData"->>'orderId');
