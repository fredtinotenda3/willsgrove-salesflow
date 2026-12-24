-- Milestone 50: uploaded SAP invoice documents, verification, printed net/VAT/gross per line, invoice source.
-- Additive only: two new enums, one new table, new nullable (or defaulted) columns. No column is dropped or
-- retyped. The one data change classifies existing invoices by where they came from (idempotent).

CREATE TYPE "SapInvoiceSource" AS ENUM ('CSV_IMPORT', 'SALESFLOW_RECORD', 'DOCUMENT_UPLOAD');
CREATE TYPE "InvoiceDocumentStatus" AS ENUM ('UPLOADED', 'READ', 'READ_FAILED', 'VERIFIED', 'REJECTED');

ALTER TABLE "User" ADD COLUMN "canReconcileInvoices" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "InvoiceDocument" (
    "id" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "originalFileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "status" "InvoiceDocumentStatus" NOT NULL DEFAULT 'UPLOADED',
    "extraction" JSONB,
    "extractionError" TEXT,
    "orderHintId" TEXT,
    "rejectionReason" TEXT,
    "uploadedById" TEXT NOT NULL,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMPTZ(6),
    "isDemo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "InvoiceDocument_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InvoiceDocument_checksum_key" ON "InvoiceDocument"("checksum");
CREATE INDEX "InvoiceDocument_status_idx" ON "InvoiceDocument"("status");
CREATE INDEX "InvoiceDocument_createdAt_idx" ON "InvoiceDocument"("createdAt");
CREATE INDEX "InvoiceDocument_isDemo_idx" ON "InvoiceDocument"("isDemo");
ALTER TABLE "InvoiceDocument" ADD CONSTRAINT "InvoiceDocument_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceDocument" ADD CONSTRAINT "InvoiceDocument_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SapInvoice"
    ADD COLUMN "source" "SapInvoiceSource" NOT NULL DEFAULT 'CSV_IMPORT',
    ADD COLUMN "fiscalVerificationCode" TEXT,
    ADD COLUMN "customerAddressRaw" TEXT,
    ADD COLUMN "discountTotal" DECIMAL(18,4),
    ADD COLUMN "invoiceDocumentId" TEXT,
    ADD COLUMN "verifiedById" TEXT,
    ADD COLUMN "verifiedAt" TIMESTAMPTZ(6);
CREATE UNIQUE INDEX "SapInvoice_fiscalVerificationCode_key" ON "SapInvoice"("fiscalVerificationCode");
CREATE UNIQUE INDEX "SapInvoice_invoiceDocumentId_key" ON "SapInvoice"("invoiceDocumentId");
CREATE INDEX "SapInvoice_source_idx" ON "SapInvoice"("source");
ALTER TABLE "SapInvoice" ADD CONSTRAINT "SapInvoice_invoiceDocumentId_fkey" FOREIGN KEY ("invoiceDocumentId") REFERENCES "InvoiceDocument"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SapInvoice" ADD CONSTRAINT "SapInvoice_verifiedById_fkey" FOREIGN KEY ("verifiedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SapInvoiceLine"
    ADD COLUMN "netAmount" DECIMAL(18,4),
    ADD COLUMN "taxAmount" DECIMAL(18,4),
    ADD COLUMN "grossAmount" DECIMAL(18,4);

-- Existing invoices typed in SalesFlow ("Record invoice") were marked in rawSourceData; everything else came from
-- a SAP CSV export (the column default).
UPDATE "SapInvoice" SET "source" = 'SALESFLOW_RECORD' WHERE "rawSourceData"->>'source' = 'NATIVE_RECORDING';
