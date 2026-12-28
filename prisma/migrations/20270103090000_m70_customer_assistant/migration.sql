-- Milestone 70. Additive only: portal messages in the existing inbox and outbox, with their replies.
ALTER TYPE "MessageChannel" ADD VALUE 'PORTAL';
ALTER TYPE "MessageIntakeStatus" ADD VALUE 'ANSWERED';
ALTER TYPE "OutboundMessageType" ADD VALUE 'ASSISTANT_REPLY';
ALTER TYPE "OutboundMessageType" ADD VALUE 'STAFF_REPLY';
ALTER TYPE "NotificationType" ADD VALUE 'PORTAL_QUOTATION_ANSWERED';
ALTER TABLE "MessageIntake" ADD COLUMN "portalAccountId" TEXT;
ALTER TABLE "MessageIntake" ADD COLUMN "replyDraft" TEXT;
ALTER TABLE "MessageIntake" ADD COLUMN "needsPersonBecause" VARCHAR(500);
ALTER TABLE "MessageIntake" ADD CONSTRAINT "MessageIntake_portalAccountId_fkey" FOREIGN KEY ("portalAccountId") REFERENCES "PortalAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "MessageIntake_portalAccountId_idx" ON "MessageIntake"("portalAccountId");
ALTER TABLE "OutboundMessage" ADD COLUMN "inReplyToId" TEXT;
ALTER TABLE "OutboundMessage" ADD COLUMN "readByCustomerAt" TIMESTAMPTZ(6);
ALTER TABLE "OutboundMessage" ADD CONSTRAINT "OutboundMessage_inReplyToId_fkey" FOREIGN KEY ("inReplyToId") REFERENCES "MessageIntake"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "OutboundMessage_inReplyToId_idx" ON "OutboundMessage"("inReplyToId");
