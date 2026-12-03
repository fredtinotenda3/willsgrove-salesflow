-- Milestone 17B: product cost history, customer pins, depot, corridors,
-- routing cache and fleet cost rates.
--
-- ADDITIVE: new enums, new tables, new NULLABLE columns on CustomerLocation,
-- Trip and TripStop. No existing row needs a backfill.

-- CreateEnum
CREATE TYPE "GeoBasis" AS ENUM ('ACTUAL_PIN', 'GEOCODED');
CREATE TYPE "DistanceBasis" AS ENUM ('ACTUAL', 'ROUTED', 'ESTIMATED');
CREATE TYPE "ProductCostSource" AS ENUM ('MANUAL', 'IMPORT');

-- AlterTable
ALTER TABLE "CustomerLocation"
  ADD COLUMN "latitude" DECIMAL(9,6),
  ADD COLUMN "longitude" DECIMAL(9,6),
  ADD COLUMN "geoBasis" "GeoBasis",
  ADD COLUMN "geoConfidence" DECIMAL(4,3),
  ADD COLUMN "geoProvider" TEXT,
  ADD COLUMN "pinnedById" TEXT,
  ADD COLUMN "pinnedAt" TIMESTAMPTZ(6);

ALTER TABLE "Trip"
  ADD COLUMN "corridorId" TEXT,
  ADD COLUMN "depotId" TEXT,
  ADD COLUMN "routedDistanceKm" DECIMAL(10,2),
  ADD COLUMN "routedDurationMin" DECIMAL(10,1),
  ADD COLUMN "routedBasis" "DistanceBasis",
  ADD COLUMN "routedProvider" TEXT,
  ADD COLUMN "routedAt" TIMESTAMPTZ(6);

ALTER TABLE "TripStop"
  ADD COLUMN "legDistanceKm" DECIMAL(10,2),
  ADD COLUMN "legDurationMin" DECIMAL(10,1),
  ADD COLUMN "legBasis" "DistanceBasis";

-- CreateTable
CREATE TABLE "ProductCostImportBatch" (
    "id" TEXT NOT NULL,
    "originalFileName" TEXT NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "importedCount" INTEGER NOT NULL,
    "skippedCount" INTEGER NOT NULL,
    "columnMapping" JSONB NOT NULL,
    "rowErrors" JSONB NOT NULL,
    "importedById" TEXT NOT NULL,
    "importedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProductCostImportBatch_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProductCost" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "unitCost" DECIMAL(18,4) NOT NULL,
    "unitOfMeasure" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "source" "ProductCostSource" NOT NULL,
    "importBatchId" TEXT,
    "note" TEXT,
    "enteredById" TEXT NOT NULL,
    "enteredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "ProductCost_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Depot" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "Depot_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Corridor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "Corridor_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "VehicleCostRate" (
    "id" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "fuelLitresPer100Km" DECIMAL(8,2),
    "runningCostPerKm" DECIMAL(12,4),
    "effectiveFrom" DATE NOT NULL,
    "note" TEXT,
    "enteredById" TEXT NOT NULL,
    "enteredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VehicleCostRate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "FuelPrice" (
    "id" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "pricePerLitre" DECIMAL(12,4) NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "note" TEXT,
    "enteredById" TEXT NOT NULL,
    "enteredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FuelPrice_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "RouteCache" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "coordinatesHash" TEXT NOT NULL,
    "distanceMeters" INTEGER NOT NULL,
    "durationSeconds" INTEGER NOT NULL,
    "legs" JSONB NOT NULL,
    "geometry" JSONB,
    "fetchedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "RouteCache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProductCost_productId_currency_effectiveFrom_idx" ON "ProductCost"("productId", "currency", "effectiveFrom" DESC);
CREATE INDEX "ProductCost_importBatchId_idx" ON "ProductCost"("importBatchId");
CREATE INDEX "ProductCost_isDemo_idx" ON "ProductCost"("isDemo");
CREATE UNIQUE INDEX "Depot_name_key" ON "Depot"("name");
CREATE UNIQUE INDEX "Corridor_name_key" ON "Corridor"("name");
CREATE INDEX "VehicleCostRate_vehicleId_effectiveFrom_idx" ON "VehicleCostRate"("vehicleId", "effectiveFrom" DESC);
CREATE INDEX "FuelPrice_currency_effectiveFrom_idx" ON "FuelPrice"("currency", "effectiveFrom" DESC);
CREATE UNIQUE INDEX "RouteCache_provider_coordinatesHash_key" ON "RouteCache"("provider", "coordinatesHash");
CREATE INDEX "RouteCache_expiresAt_idx" ON "RouteCache"("expiresAt");
CREATE INDEX "Trip_corridorId_idx" ON "Trip"("corridorId");

-- AddForeignKey
ALTER TABLE "CustomerLocation" ADD CONSTRAINT "CustomerLocation_pinnedById_fkey" FOREIGN KEY ("pinnedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_corridorId_fkey" FOREIGN KEY ("corridorId") REFERENCES "Corridor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_depotId_fkey" FOREIGN KEY ("depotId") REFERENCES "Depot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductCostImportBatch" ADD CONSTRAINT "ProductCostImportBatch_importedById_fkey" FOREIGN KEY ("importedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductCost" ADD CONSTRAINT "ProductCost_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductCost" ADD CONSTRAINT "ProductCost_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ProductCostImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductCost" ADD CONSTRAINT "ProductCost_enteredById_fkey" FOREIGN KEY ("enteredById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VehicleCostRate" ADD CONSTRAINT "VehicleCostRate_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "VehicleCostRate" ADD CONSTRAINT "VehicleCostRate_enteredById_fkey" FOREIGN KEY ("enteredById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FuelPrice" ADD CONSTRAINT "FuelPrice_enteredById_fkey" FOREIGN KEY ("enteredById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
