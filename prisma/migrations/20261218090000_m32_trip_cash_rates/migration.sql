-- Milestone 32: standard trip cash rates (dated, approved), delivery routes,
-- and the standard each advance line was filled from. Additive only: no
-- existing row or column changes, existing trips and advances keep their values.

-- New expense purposes. Not used anywhere in this migration (Postgres does not
-- allow a new enum value to be used in the transaction that adds it).
ALTER TYPE "TripExpenseCategory" ADD VALUE IF NOT EXISTS 'MEALS';
ALTER TYPE "TripExpenseCategory" ADD VALUE IF NOT EXISTS 'ACCOMMODATION';

CREATE TYPE "TripCashRateKind" AS ENUM ('TOLLS', 'TEAM_MEALS', 'TEAM_MEALS_TRANSPORT', 'ONE_PERSON_MEALS', 'ACCOMMODATION');
CREATE TYPE "TripCashRateStatus" AS ENUM ('DRAFT', 'APPROVED', 'RETIRED');

CREATE TABLE "TripRoute" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "matchTerms" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "TripRoute_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TripRoute_name_key" ON "TripRoute"("name");
-- Route names are unique ignoring case too ("Marondera" and "marondera" are one route).
CREATE UNIQUE INDEX "TripRoute_name_lower_key" ON "TripRoute"(LOWER("name"));

CREATE TABLE "TripCashRate" (
    "id" TEXT NOT NULL,
    "kind" "TripCashRateKind" NOT NULL,
    "routeId" TEXT,
    "amountUsd" DECIMAL(12,2) NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "status" "TripCashRateStatus" NOT NULL DEFAULT 'DRAFT',
    "note" VARCHAR(500),
    "evidence" VARCHAR(500),
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMPTZ(6),
    "retiredById" TEXT,
    "retiredAt" TIMESTAMPTZ(6),
    "retireReason" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "TripCashRate_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TripCashRate_amount_positive" CHECK ("amountUsd" > 0),
    CONSTRAINT "TripCashRate_dates_ordered" CHECK ("validTo" IS NULL OR "validTo" >= "validFrom"),
    CONSTRAINT "TripCashRate_tolls_need_route" CHECK ("kind" <> 'TOLLS' OR "routeId" IS NOT NULL)
);
CREATE INDEX "TripCashRate_kind_status_routeId_idx" ON "TripCashRate"("kind", "status", "routeId");
CREATE INDEX "TripCashRate_routeId_idx" ON "TripCashRate"("routeId");
ALTER TABLE "TripCashRate" ADD CONSTRAINT "TripCashRate_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "TripRoute"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Trip" ADD COLUMN "nightsAway" INTEGER;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_nightsAway_range" CHECK ("nightsAway" IS NULL OR ("nightsAway" >= 0 AND "nightsAway" <= 60));

ALTER TABLE "TripCashAdvance" ADD COLUMN "standardRateId" TEXT,
ADD COLUMN "standardQuantity" DECIMAL(12,3),
ADD COLUMN "standardAmount" DECIMAL(18,4),
ADD COLUMN "varianceReason" TEXT;
CREATE INDEX "TripCashAdvance_standardRateId_idx" ON "TripCashAdvance"("standardRateId");
ALTER TABLE "TripCashAdvance" ADD CONSTRAINT "TripCashAdvance_standardRateId_fkey" FOREIGN KEY ("standardRateId") REFERENCES "TripCashRate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- A standard is all-or-nothing on a line.
ALTER TABLE "TripCashAdvance" ADD CONSTRAINT "TripCashAdvance_standard_complete" CHECK (("standardRateId" IS NULL AND "standardAmount" IS NULL AND "standardQuantity" IS NULL) OR ("standardRateId" IS NOT NULL AND "standardAmount" IS NOT NULL AND "standardQuantity" IS NOT NULL));
