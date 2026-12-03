import { z } from "zod";

/** Milestone 17B -- request schemas for cost, fleet-rate and routing data. */

const positive = (label: string, decimals: number) =>
  z
    .string()
    .trim()
    .regex(new RegExp(`^\\d{1,14}(\\.\\d{1,${decimals}})?$`), `Enter ${label} as a number with up to ${decimals} decimals.`)
    .refine((v) => Number(v) > 0, `${label[0].toUpperCase()}${label.slice(1)} must be more than zero.`);
const currency = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code, e.g. USD."));
const isoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date such as 2026-12-01.")
  .refine((v) => !Number.isNaN(new Date(`${v}T00:00:00Z`).getTime()) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v, "That date does not exist.");
const note = z.string().trim().max(500).optional();
const lat = z.number().finite().min(-90).max(90);
const lng = z.number().finite().min(-180).max(180);
const name = z.string().trim().min(2, "Enter a name.").max(120);
const reason = z.string().trim().min(3, "Give a reason.").max(1000);

export const productCostSchema = z.object({
  productId: z.string().min(1),
  currency: currency.default("USD"),
  unitCost: positive("the unit cost", 4),
  effectiveFrom: isoDate,
  note,
});

export const fuelPriceSchema = z.object({ currency: currency.default("USD"), pricePerLitre: positive("the price per litre", 4), effectiveFrom: isoDate, note });

export const vehicleCostRateSchema = z
  .object({
    vehicleId: z.string().min(1),
    currency: currency.default("USD"),
    fuelLitresPer100Km: positive("litres per 100 km", 2).optional(),
    runningCostPerKm: positive("the running cost per km", 4).optional(),
    effectiveFrom: isoDate,
    note,
  })
  .refine((v) => v.fuelLitresPer100Km !== undefined || v.runningCostPerKm !== undefined, { message: "Enter the fuel standard, the running cost per km, or both.", path: ["fuelLitresPer100Km"] });

export const depotSchema = z.object({ name, latitude: lat, longitude: lng, isDefault: z.boolean().default(false), isActive: z.boolean().default(true) });
export const corridorSchema = z.object({ name, description: z.string().trim().max(500).optional(), isActive: z.boolean().default(true) });

export const pinSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pin"), latitude: lat, longitude: lng, basis: z.enum(["ACTUAL_PIN", "GEOCODED"]), confidence: z.number().min(0).max(1).optional(), provider: z.string().trim().max(40).optional() }),
  z.object({ action: z.literal("clear"), reason }),
]);

export const geocodeSchema = z.object({ text: z.string().trim().min(3, "Enter an address to search for.").max(300) });

export const tripCorridorSchema = z.object({ corridorId: z.string().min(1).nullable(), depotId: z.string().min(1).nullable().optional() });
export const tripStopOrderSchema = z.object({ stopIds: z.array(z.string().min(1)).min(1).max(100), reason: z.string().trim().max(1000).optional() });
export const standardRunningCostSchema = z.object({ distanceBasis: z.enum(["ACTUAL", "ROUTED", "ESTIMATED"]) });

export const costImportConfirmSchema = z.object({
  mapping: z.record(z.string(), z.number().int().min(0).max(200)),
  defaultCurrency: currency.default("USD"),
  defaultEffectiveFrom: isoDate,
});
