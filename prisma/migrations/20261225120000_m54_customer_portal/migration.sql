-- Milestone 54: customer portal foundation. Additive only: new enum values, new tables, nullable columns and one
-- boolean with a default. No existing row changes meaning.

ALTER TYPE "OrderSource" ADD VALUE IF NOT EXISTS 'CUSTOMER_PORTAL';
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'AWAITING_ACCEPTANCE';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PORTAL_ORDER_SUBMITTED';

CREATE TYPE "PortalAccountStatus" AS ENUM ('INVITED', 'ACTIVE', 'DISABLED');
CREATE TYPE "PortalTokenKind" AS ENUM ('INVITE', 'RESET');

ALTER TABLE "Customer" ADD COLUMN "portalPricesVisible" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "PortalAccount" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT,
    "status" "PortalAccountStatus" NOT NULL DEFAULT 'INVITED',
    "invitedById" TEXT NOT NULL,
    "lastLoginAt" TIMESTAMPTZ(6),
    "disabledAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "PortalAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PortalAccount_customerId_key" ON "PortalAccount"("customerId");
CREATE UNIQUE INDEX "PortalAccount_email_key" ON "PortalAccount"("email");
ALTER TABLE "PortalAccount" ADD CONSTRAINT "PortalAccount_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PortalAccount" ADD CONSTRAINT "PortalAccount_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PortalSession" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,
    "revokedAt" TIMESTAMPTZ(6),
    "userAgent" TEXT,
    "ipAddress" TEXT,
    CONSTRAINT "PortalSession_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PortalSession_accountId_idx" ON "PortalSession"("accountId");
ALTER TABLE "PortalSession" ADD CONSTRAINT "PortalSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PortalAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PortalToken" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" "PortalTokenKind" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,
    "usedAt" TIMESTAMPTZ(6),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PortalToken_tokenHash_key" ON "PortalToken"("tokenHash");
CREATE INDEX "PortalToken_accountId_idx" ON "PortalToken"("accountId");
ALTER TABLE "PortalToken" ADD CONSTRAINT "PortalToken_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PortalAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PortalToken" ADD CONSTRAINT "PortalToken_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PortalAuthAttempt" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PortalAuthAttempt_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PortalAuthAttempt_key_createdAt_idx" ON "PortalAuthAttempt"("key", "createdAt");

CREATE TABLE "PortalDraft" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "customerPoReference" TEXT,
    "deliveryInstructions" TEXT,
    "requestedDeliveryDate" DATE,
    "submittedOrderId" TEXT,
    "submittedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "PortalDraft_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PortalDraft_submittedOrderId_key" ON "PortalDraft"("submittedOrderId");
CREATE INDEX "PortalDraft_accountId_submittedAt_idx" ON "PortalDraft"("accountId", "submittedAt");
ALTER TABLE "PortalDraft" ADD CONSTRAINT "PortalDraft_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "PortalAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PortalDraft" ADD CONSTRAINT "PortalDraft_submittedOrderId_fkey" FOREIGN KEY ("submittedOrderId") REFERENCES "CustomerOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "PortalDraftLine" (
    "id" TEXT NOT NULL,
    "draftId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "quantity" DECIMAL(18,4) NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "PortalDraftLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PortalDraftLine_draftId_idx" ON "PortalDraftLine"("draftId");
ALTER TABLE "PortalDraftLine" ADD CONSTRAINT "PortalDraftLine_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "PortalDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PortalDraftLine" ADD CONSTRAINT "PortalDraftLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CustomerOrder" ADD COLUMN "portalAccountId" TEXT;
ALTER TABLE "CustomerOrder" ADD COLUMN "acceptedById" TEXT;
ALTER TABLE "CustomerOrder" ADD COLUMN "acceptedAt" TIMESTAMPTZ(6);
CREATE INDEX "CustomerOrder_portalAccountId_idx" ON "CustomerOrder"("portalAccountId");
ALTER TABLE "CustomerOrder" ADD CONSTRAINT "CustomerOrder_portalAccountId_fkey" FOREIGN KEY ("portalAccountId") REFERENCES "PortalAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerOrder" ADD CONSTRAINT "CustomerOrder_acceptedById_fkey" FOREIGN KEY ("acceptedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
