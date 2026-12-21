-- Milestone 40: a trip on a hired truck records what is paid to the truck's owner as a "Vehicle hire" trip cost line.
-- Additive only: a new value on the trip cost category enum. No existing row changes.
ALTER TYPE "TripCostCategory" ADD VALUE IF NOT EXISTS 'VEHICLE_HIRE';
