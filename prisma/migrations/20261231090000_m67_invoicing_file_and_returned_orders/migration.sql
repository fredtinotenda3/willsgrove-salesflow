-- Milestone 67. Additive only.
-- The total and the email of each invoicing file, so the order page shows what was sent.
ALTER TABLE "OrderHandover" ADD COLUMN "totalAmount" DECIMAL(18,2);
ALTER TABLE "OrderHandover" ADD COLUMN "currencyCode" TEXT;
ALTER TABLE "OrderHandover" ADD COLUMN "emailedTo" TEXT;
ALTER TABLE "OrderHandover" ADD COLUMN "emailedAt" TIMESTAMPTZ(6);
-- The lines staff asked the customer to correct, and the draft that corrects them.
ALTER TABLE "CustomerOrder" ADD COLUMN "returnedLineNumbers" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE "PortalDraft" ADD COLUMN "correctsOrderId" TEXT;
ALTER TABLE "PortalDraft" ADD CONSTRAINT "PortalDraft_correctsOrderId_fkey" FOREIGN KEY ("correctsOrderId") REFERENCES "CustomerOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "PortalDraft_correctsOrderId_idx" ON "PortalDraft"("correctsOrderId");
ALTER TABLE "PortalDraftLine" ADD COLUMN "toFix" BOOLEAN NOT NULL DEFAULT false;
