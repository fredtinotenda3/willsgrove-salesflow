-- Milestone 33: a line cost corrected from the Buying Costs book (scripts/audit-order-line-prices.ts) is recorded
-- with unitCostSource 'PRICE_BOOK'. Widens the M21 check; existing rows ('BUYING_COST', 'ENTERED') still pass.
ALTER TABLE "OrderLine" DROP CONSTRAINT IF EXISTS "OrderLine_unitCost_source_check";
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_unitCost_source_check" CHECK ("unitCost" IS NULL OR "unitCostSource" IN ('BUYING_COST', 'ENTERED', 'PRICE_BOOK'));
