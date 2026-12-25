-- Milestone 52: invoice ageing reminders. Additive only: one notification type, one enum, two tables.

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'INVOICE_AGEING';

CREATE TYPE "InvoiceAgeingLevel" AS ENUM ('APPROACHING', 'OVERDUE', 'SIGNIFICANTLY_OVERDUE');

CREATE TABLE "InvoiceAgeingRun" (
    "id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "startedAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(6),
    "ordersWaiting" INTEGER,
    "alertsRaised" INTEGER,
    "notificationsSent" INTEGER,
    "error" TEXT,
    CONSTRAINT "InvoiceAgeingRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "InvoiceAgeingRun_startedAt_idx" ON "InvoiceAgeingRun"("startedAt");

CREATE TABLE "InvoiceAgeingAlert" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "level" "InvoiceAgeingLevel" NOT NULL,
    "clockStartedAt" TIMESTAMPTZ(6) NOT NULL,
    "hoursWaiting" INTEGER NOT NULL,
    "thresholdHours" INTEGER NOT NULL,
    "recipientCount" INTEGER NOT NULL,
    "inDigest" BOOLEAN NOT NULL DEFAULT false,
    "runId" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InvoiceAgeingAlert_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InvoiceAgeingAlert_orderId_level_clockStartedAt_key" ON "InvoiceAgeingAlert"("orderId", "level", "clockStartedAt");
CREATE INDEX "InvoiceAgeingAlert_createdAt_idx" ON "InvoiceAgeingAlert"("createdAt");
ALTER TABLE "InvoiceAgeingAlert" ADD CONSTRAINT "InvoiceAgeingAlert_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "CustomerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InvoiceAgeingAlert" ADD CONSTRAINT "InvoiceAgeingAlert_runId_fkey" FOREIGN KEY ("runId") REFERENCES "InvoiceAgeingRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
