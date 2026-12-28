-- Milestone 69. Additive only: whose truck each vehicle is, so a trip works out its costs from the truck.
ALTER TABLE "Vehicle" ADD COLUMN "isHired" BOOLEAN;
ALTER TABLE "Vehicle" ADD COLUMN "hiredFrom" VARCHAR(120);
ALTER TABLE "Vehicle" ADD COLUMN "hireRateUsd" DECIMAL(12,2);
-- As told by Willsgrove on 26 December 2026. Other vehicles stay "not said". Both can be changed under Admin, Fleet.
UPDATE "Vehicle" SET "isHired" = true WHERE upper(regexp_replace("registrationNumber", '[^A-Za-z0-9]', '', 'g')) IN ('AGT9080', 'AFT7496', 'AFG6749');
UPDATE "Vehicle" SET "isHired" = false WHERE upper(regexp_replace("registrationNumber", '[^A-Za-z0-9]', '', 'g')) IN ('AFK5777', 'AFU0078');
