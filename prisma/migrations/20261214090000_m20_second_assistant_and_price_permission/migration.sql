-- Milestone 20 (additive only): optional second assistant on a trip and on its
-- dispatches, and the "may manage prices" user flag. No existing row changes:
-- every trip and dispatch made before this keeps its single assistant.
ALTER TABLE "Trip" ADD COLUMN "secondAssistantId" TEXT;
ALTER TABLE "DispatchRecord" ADD COLUMN "secondAssistantId" TEXT;
ALTER TABLE "User" ADD COLUMN "canManagePrices" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "Trip_secondAssistantId_idx" ON "Trip"("secondAssistantId");
CREATE INDEX "DispatchRecord_secondAssistantId_idx" ON "DispatchRecord"("secondAssistantId");

ALTER TABLE "Trip" ADD CONSTRAINT "Trip_secondAssistantId_fkey" FOREIGN KEY ("secondAssistantId") REFERENCES "Personnel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispatchRecord" ADD CONSTRAINT "DispatchRecord_secondAssistantId_fkey" FOREIGN KEY ("secondAssistantId") REFERENCES "Personnel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A second assistant must be a different person from the first.
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_second_assistant_differs_check" CHECK ("secondAssistantId" IS NULL OR "secondAssistantId" <> "assistantId");

-- Price-sheet name aliases: a sheet's own name for a product, confirmed once by a person.
CREATE TABLE "PriceSheetAlias" (
    "id" TEXT NOT NULL,
    "aliasKey" TEXT NOT NULL,
    "sheetName" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PriceSheetAlias_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PriceSheetAlias_aliasKey_key" ON "PriceSheetAlias"("aliasKey");
CREATE INDEX "PriceSheetAlias_productId_idx" ON "PriceSheetAlias"("productId");
ALTER TABLE "PriceSheetAlias" ADD CONSTRAINT "PriceSheetAlias_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PriceSheetAlias" ADD CONSTRAINT "PriceSheetAlias_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
