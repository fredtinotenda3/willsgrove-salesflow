-- M56: portal orders carry the customer's own line wording, unit and price, and a delivery address. Additive only.
ALTER TABLE "PortalDraftLine" ADD COLUMN "customerDescription" TEXT;
ALTER TABLE "PortalDraftLine" ADD COLUMN "unitCode" TEXT;
ALTER TABLE "PortalDraftLine" ADD COLUMN "customerUnitPrice" DECIMAL(18,4);
ALTER TABLE "PortalDraft" ADD COLUMN "deliveryAddress" TEXT;
ALTER TABLE "PortalUploadLine" ADD COLUMN "customerUnitPrice" TEXT;
