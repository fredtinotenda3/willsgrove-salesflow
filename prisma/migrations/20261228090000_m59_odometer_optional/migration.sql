-- Milestone 59: odometer readings are optional for now. The default changed in code; this also turns off a value
-- saved earlier. Data only, no schema change. Turn it back on under Admin > Configuration.
UPDATE "SystemSetting" SET "value" = '0'::jsonb, "updatedById" = NULL, "updatedAt" = CURRENT_TIMESTAMP WHERE "key" = 'trips.requireOdometer';
