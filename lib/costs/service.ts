import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { MutationResult } from "@/lib/reporting/management-mutation";
import { checkMapping, validateCostImportRows, type CostColumnMapping, type CostRowError, type ImportProduct } from "@/lib/costs/product-cost";
import type { z } from "zod";
import type { corridorSchema, depotSchema, fuelPriceSchema, pinSchema, productCostSchema, vehicleCostRateSchema } from "@/lib/costs/validation";

/**
 * Milestone 17B -- writes for product cost, fuel prices, vehicle cost rates,
 * depots, corridors and customer pins. Every write and its AuditEvent commit
 * in one transaction. Cost history is append-only: there is no update or
 * delete of a ProductCost, FuelPrice or VehicleCostRate row -- a correction
 * is a newer row (same effective date, later entry wins).
 */

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const fail = (status: number, message: string) => ({ ok: false as const, status, message });

export async function addProductCost(input: z.infer<typeof productCostSchema>, actorId: string): Promise<MutationResult<{ id: string }>> {
  const product = await prisma.product.findUnique({ where: { id: input.productId }, select: { id: true, sapItemCode: true, unitOfMeasure: true } });
  if (!product) return fail(404, "Product not found.");
  if (!product.unitOfMeasure?.trim()) return fail(400, `Product ${product.sapItemCode} has no unit of measure, so a unit cost cannot be tied to a unit. Set its unit in the product catalogue first.`);
  return prisma.$transaction(async (tx) => {
    const row = await tx.productCost.create({
      data: { productId: product.id, currency: input.currency, unitCost: input.unitCost, unitOfMeasure: product.unitOfMeasure!.trim().toUpperCase(), effectiveFrom: day(input.effectiveFrom), source: "MANUAL", note: input.note || null, enteredById: actorId },
    });
    await tx.auditEvent.create({ data: { actorId, action: "PRODUCT_COST_ADDED", entityType: "Product", entityId: product.id, afterData: { costId: row.id, currency: input.currency, unitCost: input.unitCost, unitOfMeasure: row.unitOfMeasure, effectiveFrom: input.effectiveFrom } } });
    return { ok: true as const, id: row.id };
  });
}

export const MAX_IMPORT_ROWS = 20000;

export async function importProductCosts(args: {
  fileName: string;
  headers: string[];
  rows: string[][];
  mapping: CostColumnMapping;
  defaults: { currency: string; effectiveFrom: string };
  actorId: string;
  dryRun: boolean;
}): Promise<MutationResult<{ batchId: string | null; importedCount: number; skippedCount: number; errors: CostRowError[]; sample: { itemCode: string; currency: string; unitCost: string; unitOfMeasure: string; effectiveFrom: string }[] }>> {
  const mappingProblem = checkMapping(args.mapping, args.headers.length);
  if (mappingProblem) return fail(400, mappingProblem);
  if (args.rows.length > MAX_IMPORT_ROWS) return fail(400, `The file has ${args.rows.length} rows; the limit is ${MAX_IMPORT_ROWS}. Split it.`);
  const products = await prisma.product.findMany({ select: { id: true, sapItemCode: true, unitOfMeasure: true } });
  const byCode = new Map<string, ImportProduct>(products.map((p) => [p.sapItemCode.trim().toUpperCase(), { id: p.id, unitOfMeasure: p.unitOfMeasure }]));
  const { valid, errors } = validateCostImportRows(args.rows, args.mapping, byCode, args.defaults);
  const sample = valid.slice(0, 10).map((v) => ({ itemCode: v.itemCode, currency: v.currency, unitCost: v.unitCost, unitOfMeasure: v.unitOfMeasure, effectiveFrom: v.effectiveFrom }));
  if (args.dryRun) return { ok: true, batchId: null, importedCount: valid.length, skippedCount: errors.length, errors: errors.slice(0, 200), sample };
  if (valid.length === 0) return fail(400, "No row in the file is valid, so nothing was imported.");

  const columnMapping = Object.fromEntries(Object.entries(args.mapping).map(([field, index]) => [field, args.headers[index as number] ?? `column ${index}`]));
  const batchId = await prisma.$transaction(
    async (tx) => {
      const batch = await tx.productCostImportBatch.create({
        data: { originalFileName: args.fileName.slice(0, 255), rowCount: args.rows.length, importedCount: valid.length, skippedCount: errors.length, columnMapping, rowErrors: errors.slice(0, 2000) as unknown as Prisma.InputJsonValue, importedById: args.actorId },
      });
      await tx.productCost.createMany({
        data: valid.map((v) => ({ productId: v.productId, currency: v.currency, unitCost: v.unitCost, unitOfMeasure: v.unitOfMeasure, effectiveFrom: day(v.effectiveFrom), source: "IMPORT" as const, importBatchId: batch.id, note: v.note, enteredById: args.actorId })),
      });
      await tx.auditEvent.create({ data: { actorId: args.actorId, action: "PRODUCT_COST_IMPORTED", entityType: "ProductCostImportBatch", entityId: batch.id, afterData: { fileName: args.fileName, rowCount: args.rows.length, importedCount: valid.length, skippedCount: errors.length, columnMapping } } });
      return batch.id;
    },
    { timeout: 60000 }
  );
  return { ok: true, batchId, importedCount: valid.length, skippedCount: errors.length, errors: errors.slice(0, 200), sample };
}

export async function addFuelPrice(input: z.infer<typeof fuelPriceSchema>, actorId: string): Promise<MutationResult<{ id: string }>> {
  return prisma.$transaction(async (tx) => {
    const row = await tx.fuelPrice.create({ data: { currency: input.currency, pricePerLitre: input.pricePerLitre, effectiveFrom: day(input.effectiveFrom), note: input.note || null, enteredById: actorId } });
    await tx.auditEvent.create({ data: { actorId, action: "FUEL_PRICE_ADDED", entityType: "FuelPrice", entityId: row.id, afterData: { currency: input.currency, pricePerLitre: input.pricePerLitre, effectiveFrom: input.effectiveFrom } } });
    return { ok: true as const, id: row.id };
  });
}

export async function addVehicleCostRate(input: z.infer<typeof vehicleCostRateSchema>, actorId: string): Promise<MutationResult<{ id: string }>> {
  const vehicle = await prisma.vehicle.findUnique({ where: { id: input.vehicleId }, select: { id: true } });
  if (!vehicle) return fail(404, "Vehicle not found.");
  return prisma.$transaction(async (tx) => {
    const row = await tx.vehicleCostRate.create({
      data: { vehicleId: vehicle.id, currency: input.currency, fuelLitresPer100Km: input.fuelLitresPer100Km ?? null, runningCostPerKm: input.runningCostPerKm ?? null, effectiveFrom: day(input.effectiveFrom), note: input.note || null, enteredById: actorId },
    });
    await tx.auditEvent.create({ data: { actorId, action: "VEHICLE_COST_RATE_ADDED", entityType: "Vehicle", entityId: vehicle.id, afterData: { rateId: row.id, currency: input.currency, fuelLitresPer100Km: input.fuelLitresPer100Km ?? null, runningCostPerKm: input.runningCostPerKm ?? null, effectiveFrom: input.effectiveFrom } } });
    return { ok: true as const, id: row.id };
  });
}

export async function saveDepot(id: string | null, input: z.infer<typeof depotSchema>, actorId: string): Promise<MutationResult<{ id: string }>> {
  try {
    return await prisma.$transaction(async (tx) => {
      const before = id ? await tx.depot.findUnique({ where: { id } }) : null;
      if (id && !before) return fail(404, "Depot not found.");
      if (input.isDefault) await tx.depot.updateMany({ where: { isDefault: true, ...(id ? { id: { not: id } } : {}) }, data: { isDefault: false } });
      const data = { name: input.name, latitude: input.latitude, longitude: input.longitude, isDefault: input.isDefault && input.isActive, isActive: input.isActive };
      const row = id ? await tx.depot.update({ where: { id }, data }) : await tx.depot.create({ data });
      await tx.auditEvent.create({ data: { actorId, action: id ? "DEPOT_UPDATED" : "DEPOT_CREATED", entityType: "Depot", entityId: row.id, beforeData: before ? { name: before.name, latitude: before.latitude.toString(), longitude: before.longitude.toString(), isDefault: before.isDefault, isActive: before.isActive } : undefined, afterData: data } });
      return { ok: true as const, id: row.id };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return fail(409, "A depot with that name already exists.");
    throw error;
  }
}

export async function saveCorridor(id: string | null, input: z.infer<typeof corridorSchema>, actorId: string): Promise<MutationResult<{ id: string }>> {
  try {
    return await prisma.$transaction(async (tx) => {
      const before = id ? await tx.corridor.findUnique({ where: { id } }) : null;
      if (id && !before) return fail(404, "Corridor not found.");
      const data = { name: input.name, description: input.description || null, isActive: input.isActive };
      const row = id ? await tx.corridor.update({ where: { id }, data }) : await tx.corridor.create({ data });
      await tx.auditEvent.create({ data: { actorId, action: id ? "CORRIDOR_UPDATED" : "CORRIDOR_CREATED", entityType: "Corridor", entityId: row.id, beforeData: before ? { name: before.name, description: before.description, isActive: before.isActive } : undefined, afterData: data } });
      return { ok: true as const, id: row.id };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return fail(409, "A corridor with that name already exists.");
    throw error;
  }
}

export async function setLocationPin(locationId: string, input: z.infer<typeof pinSchema>, actorId: string): Promise<MutationResult> {
  return prisma.$transaction(async (tx) => {
    const before = await tx.customerLocation.findUnique({ where: { id: locationId }, select: { id: true, latitude: true, longitude: true, geoBasis: true } });
    if (!before) return fail(404, "Location not found.");
    const data =
      input.action === "pin"
        ? { latitude: input.latitude, longitude: input.longitude, geoBasis: input.basis, geoConfidence: input.basis === "GEOCODED" ? (input.confidence ?? null) : null, geoProvider: input.basis === "GEOCODED" ? (input.provider ?? null) : null, pinnedById: actorId, pinnedAt: new Date() }
        : { latitude: null, longitude: null, geoBasis: null, geoConfidence: null, geoProvider: null, pinnedById: null, pinnedAt: null };
    await tx.customerLocation.update({ where: { id: locationId }, data });
    await tx.auditEvent.create({
      data: {
        actorId,
        action: input.action === "pin" ? "CUSTOMER_LOCATION_PINNED" : "CUSTOMER_LOCATION_PIN_CLEARED",
        entityType: "CustomerLocation",
        entityId: locationId,
        beforeData: { latitude: before.latitude?.toString() ?? null, longitude: before.longitude?.toString() ?? null, geoBasis: before.geoBasis },
        afterData: input.action === "pin" ? { latitude: input.latitude, longitude: input.longitude, geoBasis: input.basis } : { cleared: true, reason: input.reason },
      },
    });
    return { ok: true as const };
  });
}
