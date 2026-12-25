-- Milestone 55: customer portal PO upload review, saved lists and customer notifications. Additive only: new tables,
-- one new enum, two nullable columns. No existing row changes meaning.

CREATE TYPE "PortalNotificationKind" AS ENUM ('ACCEPTED', 'REJECTED', 'INVOICED', 'DISPATCHED', 'DELIVERED', 'CANCELLED');

ALTER TABLE "PortalAccount" ADD COLUMN "notificationsSyncedAt" TIMESTAMPTZ(6);

ALTER TABLE "PortalDraft" ADD COLUMN "sourceDocumentId" TEXT;
CREATE UNIQUE INDEX "PortalDraft_sourceDocumentId_key" ON "PortalDraft"("sourceDocumentId");
ALTER TABLE "PortalDraft" ADD CONSTRAINT "PortalDraft_sourceDocumentId_fkey" FOREIGN KEY ("sourceDocumentId") REFERENCES "OrderDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PortalUploadLine" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "lineNumber" INTEGER NOT NULL,
    "originalDescription" TEXT NOT NULL,
    "extractedQuantity" TEXT,
    "extractedUnit" TEXT,
    "suggestedProductId" TEXT,
    "candidates" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "resolvedAt" TIMESTAMPTZ(6),
    "resolution" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalUploadLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PortalUploadLine_draftId_resolvedAt_idx" ON "PortalUploadLine"("draftId", "resolvedAt");
ALTER TABLE "PortalUploadLine" ADD CONSTRAINT "PortalUploadLine_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "PortalDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PortalUploadLine" ADD CONSTRAINT "PortalUploadLine_suggestedProductId_fkey" FOREIGN KEY ("suggestedProductId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "PortalSavedList" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "PortalSavedList_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PortalSavedList_accountId_name_key" ON "PortalSavedList"("accountId", "name");
ALTER TABLE "PortalSavedList" ADD CONSTRAINT "PortalSavedList_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PortalAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PortalSavedListLine" (
    "id" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "PortalSavedListLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PortalSavedListLine_listId_position_idx" ON "PortalSavedListLine"("listId", "position");
ALTER TABLE "PortalSavedListLine" ADD CONSTRAINT "PortalSavedListLine_listId_fkey" FOREIGN KEY ("listId") REFERENCES "PortalSavedList"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PortalSavedListLine" ADD CONSTRAINT "PortalSavedListLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PortalNotification" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" "PortalNotificationKind" NOT NULL,
    "eventAt" TIMESTAMPTZ(6) NOT NULL,
    "readAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalNotification_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PortalNotification_accountId_orderId_kind_key" ON "PortalNotification"("accountId", "orderId", "kind");
CREATE INDEX "PortalNotification_accountId_readAt_idx" ON "PortalNotification"("accountId", "readAt");
ALTER TABLE "PortalNotification" ADD CONSTRAINT "PortalNotification_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PortalAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PortalNotification" ADD CONSTRAINT "PortalNotification_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "CustomerOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
