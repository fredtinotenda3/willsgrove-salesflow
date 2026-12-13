-- Milestone 19C: what happened to rejected goods (resold / returned to stock,
-- or written off). ADDITIVE: four NULLABLE columns on "DeliveryLine"; no
-- existing row needs a backfill. A row with no "dispositionRecordedAt" is
-- "disposition not recorded" and is treated as back in stock.

ALTER TABLE "DeliveryLine"
  ADD COLUMN "writtenOffQuantity" DECIMAL(18,4),
  ADD COLUMN "dispositionRecordedAt" TIMESTAMPTZ(6),
  ADD COLUMN "dispositionRecordedById" TEXT,
  ADD COLUMN "dispositionNote" TEXT;

-- A write-off is only meaningful once a disposition has been recorded, and is
-- never negative. (The upper bound, rejectedQuantity, is enforced in
-- lib/contribution/disposition.ts under the delivery row lock.)
ALTER TABLE "DeliveryLine"
  ADD CONSTRAINT "DeliveryLine_writtenOffQuantity_check"
  CHECK ("writtenOffQuantity" IS NULL OR ("writtenOffQuantity" >= 0 AND "dispositionRecordedAt" IS NOT NULL));
