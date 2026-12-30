-- Milestone 85. Additive only: marks an order a person created from a SAP invoice that never had one.
ALTER TYPE "OrderSource" ADD VALUE 'SAP_INVOICE';
