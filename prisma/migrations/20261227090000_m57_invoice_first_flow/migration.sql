-- M57: invoice-first flow. Invoicing happens before delivery, so the
-- warehouse no longer types found quantities into SalesFlow. The order is
-- sent to invoicing (warehouse form + SAP handover printed together), then
-- compared with its SAP invoice, then dispatched by invoiced quantity.
-- Additive only: two nullable timestamps + actors on the order, and the
-- picking link on UnfulfilledDemand becomes optional so a shortfall found at
-- comparison can be recorded. Existing rows keep source = PICKING.

ALTER TABLE "CustomerOrder"
  ADD COLUMN "sentToInvoicingAt" TIMESTAMPTZ(6),
  ADD COLUMN "sentToInvoicingById" TEXT,
  ADD COLUMN "comparedAt" TIMESTAMPTZ(6),
  ADD COLUMN "comparedById" TEXT;

ALTER TABLE "CustomerOrder" ADD CONSTRAINT "CustomerOrder_sentToInvoicingById_fkey" FOREIGN KEY ("sentToInvoicingById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerOrder" ADD CONSTRAINT "CustomerOrder_comparedById_fkey" FOREIGN KEY ("comparedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TYPE "UnfulfilledDemandSource" AS ENUM ('PICKING', 'INVOICE_COMPARISON');

ALTER TABLE "UnfulfilledDemand"
  ALTER COLUMN "pickingSessionId" DROP NOT NULL,
  ALTER COLUMN "pickingLineId" DROP NOT NULL,
  ADD COLUMN "source" "UnfulfilledDemandSource" NOT NULL DEFAULT 'PICKING',
  ADD COLUMN "invoiceDifferenceId" TEXT;

CREATE UNIQUE INDEX "UnfulfilledDemand_invoiceDifferenceId_key" ON "UnfulfilledDemand"("invoiceDifferenceId");
ALTER TABLE "UnfulfilledDemand" ADD CONSTRAINT "UnfulfilledDemand_invoiceDifferenceId_fkey" FOREIGN KEY ("invoiceDifferenceId") REFERENCES "OrderLineInvoiceDifference"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Either a picking line or a comparison decision, never neither.
ALTER TABLE "UnfulfilledDemand" ADD CONSTRAINT "UnfulfilledDemand_source_link_check" CHECK (
  ("source" = 'PICKING' AND "pickingLineId" IS NOT NULL AND "pickingSessionId" IS NOT NULL)
  OR ("source" = 'INVOICE_COMPARISON' AND "invoiceDifferenceId" IS NOT NULL)
);

CREATE INDEX "CustomerOrder_status_comparedAt_idx" ON "CustomerOrder"("status", "comparedAt");
