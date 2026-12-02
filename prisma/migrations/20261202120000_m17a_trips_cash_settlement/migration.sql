-- Milestone 17A: Trips, cash advances and settlement.
--
-- ADDITIVE and BACKWARDS-COMPATIBLE: new enums, new enum values, new tables,
-- new NULLABLE columns (DispatchRecord.tripId/tripStopId, ApprovalRequest.tripId)
-- and one NOT NULL column with a default (User.canManageTripCash DEFAULT false).
-- No existing row needs a backfill; every existing DispatchRecord stays valid
-- with tripId NULL. Safe to run on the live Neon database.
--
-- ROLLBACK (only before any trip data is captured):
--   ALTER TABLE "DispatchRecord" DROP CONSTRAINT "DispatchRecord_tripId_fkey", DROP CONSTRAINT "DispatchRecord_tripStopId_fkey";
--   ALTER TABLE "DispatchRecord" DROP COLUMN "tripId", DROP COLUMN "tripStopId";
--   ALTER TABLE "ApprovalRequest" DROP CONSTRAINT "ApprovalRequest_tripId_fkey";
--   ALTER TABLE "ApprovalRequest" DROP COLUMN "tripId";
--   ALTER TABLE "User" DROP COLUMN "canManageTripCash";
--   DROP TABLE "TripAttachment", "TripCostLine", "TripCashReturn", "TripSettlementLine",
--              "TripSettlement", "TripCashAdvance", "TripStop", "Trip";
--   DROP TYPE "CostAllocationMethod", "TripCostBasis", "TripCostCategory",
--             "TripPaymentMethod", "TripExpenseCategory", "TripStatus";
--   (The added enum values ApprovalModule.TRIPS and
--    ApprovalActionType.TRIP_ADVANCE_EXCEEDS_THRESHOLD cannot be dropped in
--    PostgreSQL without recreating the type; leaving them unused is harmless.)

-- AlterEnum
ALTER TYPE "ApprovalModule" ADD VALUE IF NOT EXISTS 'TRIPS';
ALTER TYPE "ApprovalActionType" ADD VALUE IF NOT EXISTS 'TRIP_ADVANCE_EXCEEDS_THRESHOLD';

-- CreateEnum
CREATE TYPE "TripStatus" AS ENUM ('PLANNED', 'DEPARTED', 'COMPLETED', 'SETTLED', 'CANCELLED');
CREATE TYPE "TripExpenseCategory" AS ENUM ('FUEL', 'TOLLS', 'DRIVER_ALLOWANCE', 'ASSISTANT_ALLOWANCE', 'OTHER');
CREATE TYPE "TripPaymentMethod" AS ENUM ('CASH', 'FUEL_CARD');
CREATE TYPE "TripCostCategory" AS ENUM ('VEHICLE_RUNNING', 'MAINTENANCE_ALLOCATION', 'LOADING_LABOUR', 'REFRIGERATION', 'OTHER');
CREATE TYPE "TripCostBasis" AS ENUM ('ACTUAL', 'STANDARD');
CREATE TYPE "CostAllocationMethod" AS ENUM ('PER_DROP_THEN_VALUE', 'SALES_VALUE', 'EQUAL_PER_ORDER', 'QUANTITY_SINGLE_UNIT');

-- AlterTable
ALTER TABLE "User" ADD COLUMN "canManageTripCash" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "DispatchRecord" ADD COLUMN "tripId" TEXT, ADD COLUMN "tripStopId" TEXT;
ALTER TABLE "ApprovalRequest" ADD COLUMN "tripId" TEXT;

-- CreateTable
CREATE TABLE "Trip" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "TripStatus" NOT NULL DEFAULT 'PLANNED',
    "vehicleId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "assistantId" TEXT NOT NULL,
    "plannedDepartureAt" TIMESTAMPTZ(6),
    "departedAt" TIMESTAMPTZ(6),
    "departedById" TEXT,
    "odometerStartKm" DECIMAL(12,1),
    "returnedAt" TIMESTAMPTZ(6),
    "returnedById" TEXT,
    "odometerEndKm" DECIMAL(12,1),
    "cancelledAt" TIMESTAMPTZ(6),
    "cancelledById" TEXT,
    "cancellationReason" TEXT,
    "allocationMethod" "CostAllocationMethod" NOT NULL DEFAULT 'PER_DROP_THEN_VALUE',
    "notes" TEXT,
    "createdById" TEXT NOT NULL,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "Trip_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripStop" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "stopKey" TEXT NOT NULL,
    "customerLocationId" TEXT,
    "label" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TripStop_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripCashAdvance" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "purpose" "TripExpenseCategory" NOT NULL DEFAULT 'OTHER',
    "issuedById" TEXT NOT NULL,
    "receivedById" TEXT NOT NULL,
    "issuedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "approvalRequestId" TEXT,
    "voidedAt" TIMESTAMPTZ(6),
    "voidedById" TEXT,
    "voidReason" TEXT,
    "notes" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TripCashAdvance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripSettlement" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "settledById" TEXT NOT NULL,
    "settledAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sameUserOverrideReason" TEXT,
    "notes" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TripSettlement_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripSettlementLine" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "category" "TripExpenseCategory" NOT NULL,
    "paymentMethod" "TripPaymentMethod" NOT NULL DEFAULT 'CASH',
    "currency" VARCHAR(3) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "litres" DECIMAL(12,3),
    "pricePerLitre" DECIMAL(18,4),
    "receiptReference" TEXT,
    "correctionReason" TEXT,
    "description" TEXT,
    "enteredById" TEXT NOT NULL,
    "enteredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TripSettlementLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripCashReturn" (
    "id" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "correctionReason" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TripCashReturn_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripCostLine" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "category" "TripCostCategory" NOT NULL,
    "basis" "TripCostBasis" NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "quantity" DECIMAL(18,4),
    "unit" TEXT,
    "rate" DECIMAL(18,4),
    "description" TEXT,
    "enteredById" TEXT NOT NULL,
    "enteredAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMPTZ(6),
    "voidedById" TEXT,
    "voidReason" TEXT,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "TripCostLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TripAttachment" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "settlementLineId" TEXT,
    "originalFileName" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSize" BIGINT NOT NULL,
    "checksum" TEXT,
    "uploadedById" TEXT NOT NULL,
    "uploadedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "TripAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Trip_reference_key" ON "Trip"("reference");
CREATE INDEX "Trip_status_idx" ON "Trip"("status");
CREATE INDEX "Trip_vehicleId_driverId_status_idx" ON "Trip"("vehicleId", "driverId", "status");
CREATE INDEX "Trip_driverId_idx" ON "Trip"("driverId");
CREATE INDEX "Trip_assistantId_idx" ON "Trip"("assistantId");
CREATE INDEX "Trip_plannedDepartureAt_idx" ON "Trip"("plannedDepartureAt");
CREATE INDEX "Trip_isDemo_idx" ON "Trip"("isDemo");
CREATE UNIQUE INDEX "TripStop_tripId_sequence_key" ON "TripStop"("tripId", "sequence");
CREATE UNIQUE INDEX "TripStop_tripId_stopKey_key" ON "TripStop"("tripId", "stopKey");
CREATE INDEX "TripStop_customerLocationId_idx" ON "TripStop"("customerLocationId");
CREATE INDEX "TripCashAdvance_tripId_idx" ON "TripCashAdvance"("tripId");
CREATE INDEX "TripCashAdvance_receivedById_idx" ON "TripCashAdvance"("receivedById");
CREATE INDEX "TripCashAdvance_approvalRequestId_idx" ON "TripCashAdvance"("approvalRequestId");
CREATE INDEX "TripCashAdvance_isDemo_idx" ON "TripCashAdvance"("isDemo");
CREATE UNIQUE INDEX "TripSettlement_tripId_key" ON "TripSettlement"("tripId");
CREATE INDEX "TripSettlementLine_settlementId_idx" ON "TripSettlementLine"("settlementId");
CREATE INDEX "TripCashReturn_settlementId_idx" ON "TripCashReturn"("settlementId");
CREATE INDEX "TripCostLine_tripId_idx" ON "TripCostLine"("tripId");
CREATE INDEX "TripCostLine_isDemo_idx" ON "TripCostLine"("isDemo");
CREATE UNIQUE INDEX "TripAttachment_storageKey_key" ON "TripAttachment"("storageKey");
CREATE INDEX "TripAttachment_tripId_idx" ON "TripAttachment"("tripId");
CREATE INDEX "TripAttachment_settlementLineId_idx" ON "TripAttachment"("settlementLineId");
CREATE INDEX "TripAttachment_isDemo_idx" ON "TripAttachment"("isDemo");
CREATE INDEX "DispatchRecord_tripId_idx" ON "DispatchRecord"("tripId");
CREATE INDEX "DispatchRecord_tripStopId_idx" ON "DispatchRecord"("tripStopId");
CREATE INDEX "ApprovalRequest_tripId_idx" ON "ApprovalRequest"("tripId");

-- AddForeignKey
ALTER TABLE "DispatchRecord" ADD CONSTRAINT "DispatchRecord_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispatchRecord" ADD CONSTRAINT "DispatchRecord_tripStopId_fkey" FOREIGN KEY ("tripStopId") REFERENCES "TripStop"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Personnel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_assistantId_fkey" FOREIGN KEY ("assistantId") REFERENCES "Personnel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_departedById_fkey" FOREIGN KEY ("departedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_returnedById_fkey" FOREIGN KEY ("returnedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_cancelledById_fkey" FOREIGN KEY ("cancelledById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripStop" ADD CONSTRAINT "TripStop_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripStop" ADD CONSTRAINT "TripStop_customerLocationId_fkey" FOREIGN KEY ("customerLocationId") REFERENCES "CustomerLocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripCashAdvance" ADD CONSTRAINT "TripCashAdvance_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripCashAdvance" ADD CONSTRAINT "TripCashAdvance_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripCashAdvance" ADD CONSTRAINT "TripCashAdvance_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "Personnel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripCashAdvance" ADD CONSTRAINT "TripCashAdvance_voidedById_fkey" FOREIGN KEY ("voidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripSettlement" ADD CONSTRAINT "TripSettlement_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripSettlement" ADD CONSTRAINT "TripSettlement_settledById_fkey" FOREIGN KEY ("settledById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripSettlementLine" ADD CONSTRAINT "TripSettlementLine_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "TripSettlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripSettlementLine" ADD CONSTRAINT "TripSettlementLine_enteredById_fkey" FOREIGN KEY ("enteredById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripCashReturn" ADD CONSTRAINT "TripCashReturn_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "TripSettlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripCostLine" ADD CONSTRAINT "TripCostLine_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripCostLine" ADD CONSTRAINT "TripCostLine_enteredById_fkey" FOREIGN KEY ("enteredById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripCostLine" ADD CONSTRAINT "TripCostLine_voidedById_fkey" FOREIGN KEY ("voidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripAttachment" ADD CONSTRAINT "TripAttachment_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripAttachment" ADD CONSTRAINT "TripAttachment_settlementLineId_fkey" FOREIGN KEY ("settlementLineId") REFERENCES "TripSettlementLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TripAttachment" ADD CONSTRAINT "TripAttachment_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
