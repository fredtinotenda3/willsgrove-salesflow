-- Milestone 23 (additive only): "Same price as" links on a price list.
-- No existing row changes; a product sells at its own price until someone links it.
CREATE TABLE "PriceLink" (
    "id" TEXT NOT NULL,
    "priceListId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "leaderProductId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PriceLink_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PriceLink_priceListId_productId_key" ON "PriceLink"("priceListId", "productId");
CREATE INDEX "PriceLink_priceListId_leaderProductId_idx" ON "PriceLink"("priceListId", "leaderProductId");
ALTER TABLE "PriceLink" ADD CONSTRAINT "PriceLink_priceListId_fkey" FOREIGN KEY ("priceListId") REFERENCES "PriceList"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PriceLink" ADD CONSTRAINT "PriceLink_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PriceLink" ADD CONSTRAINT "PriceLink_leaderProductId_fkey" FOREIGN KEY ("leaderProductId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PriceLink" ADD CONSTRAINT "PriceLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- A product cannot follow itself.
ALTER TABLE "PriceLink" ADD CONSTRAINT "PriceLink_not_self_check" CHECK ("productId" <> "leaderProductId");
