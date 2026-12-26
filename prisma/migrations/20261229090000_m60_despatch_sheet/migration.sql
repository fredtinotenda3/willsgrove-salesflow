-- Milestone 60: Despatch Sheet and diesel budget. Additive only.
ALTER TABLE "Trip" ADD COLUMN "loaderChecker" VARCHAR(80);
ALTER TABLE "Trip" ADD COLUMN "plannedDieselLitres" DECIMAL(10,1);
ALTER TABLE "TripRoute" ADD COLUMN "dieselLitres" DECIMAL(10,1);

CREATE TABLE "DespatchSheetLine" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "invoiceNumber" VARCHAR(40) NOT NULL,
    "customerName" VARCHAR(160) NOT NULL,
    "isExtra" BOOLEAN NOT NULL DEFAULT false,
    "returned" BOOLEAN,
    "binsLoaded" INTEGER,
    "binsReturned" BOOLEAN,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "DespatchSheetLine_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DespatchSheetLine_tripId_invoiceNumber_key" ON "DespatchSheetLine"("tripId", "invoiceNumber");
CREATE INDEX "DespatchSheetLine_invoiceNumber_idx" ON "DespatchSheetLine"("invoiceNumber");
ALTER TABLE "DespatchSheetLine" ADD CONSTRAINT "DespatchSheetLine_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DespatchSheetLine" ADD CONSTRAINT "DespatchSheetLine_binsLoaded_check" CHECK ("binsLoaded" IS NULL OR "binsLoaded" >= 0);
