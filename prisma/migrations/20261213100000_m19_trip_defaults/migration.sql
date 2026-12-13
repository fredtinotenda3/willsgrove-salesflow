-- Milestone 19: trip planning defaults (additive only).
CREATE TABLE "LocationTripDefault" (
    "id" TEXT NOT NULL,
    "customerLocationId" TEXT NOT NULL,
    "distanceFromDepotKm" DECIMAL(10,2),
    "tollsUsd" DECIMAL(12,2),
    "note" TEXT,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "LocationTripDefault_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LocationTripDefault_distance_check" CHECK ("distanceFromDepotKm" IS NULL OR "distanceFromDepotKm" >= 0),
    CONSTRAINT "LocationTripDefault_tolls_check" CHECK ("tollsUsd" IS NULL OR "tollsUsd" >= 0)
);

CREATE UNIQUE INDEX "LocationTripDefault_customerLocationId_key" ON "LocationTripDefault"("customerLocationId");

ALTER TABLE "LocationTripDefault" ADD CONSTRAINT "LocationTripDefault_customerLocationId_fkey" FOREIGN KEY ("customerLocationId") REFERENCES "CustomerLocation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "TripCashDefault" (
    "id" TEXT NOT NULL,
    "purpose" "TripExpenseCategory" NOT NULL,
    "amountUsd" DECIMAL(12,2) NOT NULL,
    "updatedById" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "TripCashDefault_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TripCashDefault_amount_check" CHECK ("amountUsd" >= 0)
);

CREATE UNIQUE INDEX "TripCashDefault_purpose_key" ON "TripCashDefault"("purpose");
