-- Milestone 66: a price the customer wrote on a portal order is kept and must be confirmed by staff. Additive only.
ALTER TABLE "OrderLine" ADD COLUMN "customerWrittenPrice" DECIMAL(18,4);
ALTER TABLE "OrderLine" ADD COLUMN "priceCheck" TEXT;
ALTER TABLE "OrderLine" ADD COLUMN "priceCheckedAt" TIMESTAMPTZ(6);
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_priceCheck_check" CHECK ("priceCheck" IS NULL OR "priceCheck" IN ('TO_CONFIRM', 'CONFIRMED', 'CHANGED'));
