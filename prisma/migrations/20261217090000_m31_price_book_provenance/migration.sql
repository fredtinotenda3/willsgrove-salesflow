-- Milestone 31 (additive only): record where every selling price and buying
-- cost came from. Existing rows keep NULL (entered before M31; their history
-- is in AuditEvent). No existing value changes.
CREATE TYPE "PriceEntrySource" AS ENUM ('MANUAL', 'PRICE_BOOK', 'LINKED', 'SAP_IMPORT');
ALTER TABLE "PriceListEntry" ADD COLUMN "source" "PriceEntrySource";
ALTER TABLE "PriceListEntry" ADD COLUMN "provenance" JSONB;
ALTER TABLE "ProductCost" ADD COLUMN "provenance" JSONB;
