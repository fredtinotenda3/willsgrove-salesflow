-- Milestone 31b (additive only): mark which remembered price-sheet names a
-- person actually confirmed. Existing names keep NULL: the M20 import saved a
-- name for every row it applied, including pre-ticked fuzzy suggestions, so
-- they are treated as proposals until someone confirms them again.
ALTER TABLE "PriceSheetAlias" ADD COLUMN "confirmedAt" TIMESTAMPTZ(6);
