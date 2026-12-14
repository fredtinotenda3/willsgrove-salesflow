-- Additive: marks a handover that carries the Unit Cost column.
ALTER TABLE "OrderHandover" ADD COLUMN "includesCost" BOOLEAN NOT NULL DEFAULT false;
