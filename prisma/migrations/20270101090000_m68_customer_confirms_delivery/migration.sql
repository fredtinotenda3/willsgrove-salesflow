-- Milestone 68. Additive only.
-- The customer's own confirmation of a delivery, in the portal.
ALTER TABLE "DeliveryRecord" ADD COLUMN "confirmedByPortalAccountId" TEXT;
ALTER TABLE "DeliveryRecord" ADD COLUMN "confirmedByCustomerAt" TIMESTAMPTZ(6);
ALTER TABLE "DeliveryRecord" ADD CONSTRAINT "DeliveryRecord_confirmedByPortalAccountId_fkey" FOREIGN KEY ("confirmedByPortalAccountId") REFERENCES "PortalAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "DeliveryRecord_confirmedByPortalAccountId_idx" ON "DeliveryRecord"("confirmedByPortalAccountId");
-- Claims the customer raises in the portal, once per submission.
ALTER TABLE "InvoiceClaim" ADD COLUMN "reportedByPortalAccountId" TEXT;
ALTER TABLE "InvoiceClaim" ADD COLUMN "submissionKey" TEXT;
ALTER TABLE "InvoiceClaim" ADD CONSTRAINT "InvoiceClaim_reportedByPortalAccountId_fkey" FOREIGN KEY ("reportedByPortalAccountId") REFERENCES "PortalAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "InvoiceClaim_reportedByPortalAccountId_idx" ON "InvoiceClaim"("reportedByPortalAccountId");
CREATE UNIQUE INDEX "InvoiceClaim_submissionKey_key" ON "InvoiceClaim"("submissionKey");
-- Staff notifications for these events.
ALTER TYPE "NotificationType" ADD VALUE 'PORTAL_DELIVERY_CONFIRMED';
ALTER TYPE "NotificationType" ADD VALUE 'PORTAL_CLAIM_RAISED';
ALTER TYPE "NotificationType" ADD VALUE 'TRIP_CLOSED_BY_CUSTOMER';
ALTER TYPE "NotificationType" ADD VALUE 'TRIP_HELD_OPEN';
