import { z } from "zod";

/** Milestone 20 -- request shapes for the Prices API. Prices travel as strings so no precision is lost. */
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "Invalid id.");
const money = z.union([z.string(), z.number()]).transform((v) => String(v).trim());
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date such as 2026-12-14.");

export const addSellingSchema = z.object({ priceListId: id, productId: id, unitPrice: money, validFrom: day.optional() }).strict();
export const changeSellingSchema = z.object({ unitPrice: money, mode: z.enum(["fix", "change"]), from: day.optional() }).strict();
export const endSellingSchema = z.object({ lastDay: day }).strict();
export const deleteSellingSchema = z.object({ reason: z.string().trim().min(3).max(300) }).strict();
/** "Same price as": productId sells at leaderProductId's price on the list. */
export const linkPriceSchema = z.object({ priceListId: id, productId: id, leaderProductId: id }).strict();
export const unlinkPriceSchema = z.object({ priceListId: id, productId: id }).strict();
/** A unit of measure code as typed or picked: letters, digits and a few separators, saved upper-case (KG, EA, PNT, BOX ...). */
export const unitCode = z.string().trim().min(1).max(12).regex(/^[A-Za-z0-9/.-]+$/, "Use letters and digits only, e.g. KG, EA, PNT.");
export const setProductUnitSchema = z.object({ productId: id, unit: unitCode }).strict();
export const addBuyingSchema = z.object({ productId: id, unitCost: money, effectiveFrom: day.optional(), note: z.string().trim().max(300).optional(), unit: unitCode.optional() }).strict();

export const sheetTargetSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("SELLING"), priceListId: id }), z.object({ kind: z.literal("BUYING") })]);
export const applySheetSchema = z
  .object({
    target: sheetTargetSchema,
    effectiveFrom: day.optional(),
    saveAliases: z.boolean().default(true),
    rows: z.array(z.object({ name: z.string().trim().min(1).max(200), price: money, productId: id }).strict()).min(1).max(2000),
  })
  .strict();
