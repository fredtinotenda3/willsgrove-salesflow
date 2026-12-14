-- Additive only: the buying cost frozen on an order line at creation.
ALTER TABLE "OrderLine" ADD COLUMN "unitCost" DECIMAL(18,4);
ALTER TABLE "OrderLine" ADD COLUMN "unitCostSource" TEXT;
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_unitCost_nonneg_check" CHECK ("unitCost" IS NULL OR "unitCost" >= 0);
ALTER TABLE "OrderLine" ADD CONSTRAINT "OrderLine_unitCost_source_check" CHECK ("unitCost" IS NULL OR "unitCostSource" IN ('BUYING_COST','ENTERED'));
