import { z } from "zod";
import { COST_ALLOCATION_METHODS, TRIP_COST_BASES, TRIP_COST_CATEGORIES, TRIP_EXPENSE_CATEGORIES, TRIP_PAYMENT_METHODS } from "@/lib/trips/constants";

/** Milestone 17A -- request schemas for the trip routes. */

const money = z
  .string()
  .trim()
  .regex(/^\d{1,14}(\.\d{1,4})?$/, "Enter an amount such as 120 or 120.50.");
const signedMoney = z
  .string()
  .trim()
  .regex(/^-?\d{1,14}(\.\d{1,4})?$/, "Enter an amount such as 12.50 or -12.50.");
const currency = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .pipe(z.string().regex(/^[A-Z]{3}$/, "Use a three-letter currency code, e.g. USD or ZWG."));
const odometer = z
  .string()
  .trim()
  .regex(/^\d{1,7}(\.\d)?$/, "Enter the odometer reading in km, e.g. 182345 or 182345.5.");
const reason = z.string().trim().min(3, "Give a reason.").max(1000);
const optionalText = z.string().trim().max(1000).optional();

export const advanceLineSchema = z.object({
  currency,
  amount: money.refine((v) => Number(v) > 0, "The amount must be more than zero."),
  purpose: z.enum(TRIP_EXPENSE_CATEGORIES).default("OTHER"),
  receivedById: z.string().min(1, "Choose who received the cash."),
  notes: optionalText,
  /** Milestone 32: the approved standard rate this line was filled from. The server re-checks it and works out the standard amount itself. */
  standardRateId: z.string().min(1).max(64).optional(),
  /** Nights for accommodation; 1 for every other standard. */
  standardQuantity: z.string().trim().regex(/^\d{1,2}$/, "Use a whole number of nights.").optional(),
  /** Why the amount given differs from the standard (optional, shown at settlement). */
  varianceReason: z.string().trim().max(500).optional(),
});

export const recordAdvanceSchema = z.object({
  lines: z.array(advanceLineSchema).min(1, "Add at least one advance line.").max(20),
  reason: z.string().trim().max(1000).optional(),
});
export type RecordAdvanceInput = z.infer<typeof recordAdvanceSchema>;

/** The trip part of the dispatch form. Absent = attach to the open trip for this vehicle and driver, or open one. */
export const dispatchTripChoiceSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("new") }),
  z.object({ mode: z.literal("existing"), tripId: z.string().min(1) }),
]);
export type DispatchTripChoice = z.infer<typeof dispatchTripChoiceSchema>;

export const voidSchema = z.object({ reason });

export const departTripSchema = z.object({ odometerStartKm: odometer.optional() });
export const returnTripSchema = z.object({ odometerEndKm: odometer.optional() });
export const cancelTripSchema = z.object({ reason });

export const changeTripCrewSchema = z
  .object({
    vehicleId: z.string().min(1).optional(),
    driverId: z.string().min(1).optional(),
    assistantId: z.string().min(1).optional(),
    /** Milestone 20: a string sets the second assistant, null removes them, absent leaves them as they are. */
    secondAssistantId: z.string().min(1).nullable().optional(),
    reason,
  })
  .refine((v) => v.vehicleId || v.driverId || v.assistantId || v.secondAssistantId !== undefined, { message: "Choose what to change." });

export const settlementLineSchema = z.object({
  category: z.enum(TRIP_EXPENSE_CATEGORIES),
  paymentMethod: z.enum(TRIP_PAYMENT_METHODS).default("CASH"),
  currency,
  amount: money,
  litres: z.string().trim().regex(/^\d{1,9}(\.\d{1,3})?$/, "Litres, e.g. 85.5").optional(),
  pricePerLitre: money.optional(),
  receiptReference: z.string().trim().max(120).optional(),
  description: optionalText,
});

export const cashReturnSchema = z.object({ currency, amount: money });

export const settleTripSchema = z.object({
  lines: z.array(settlementLineSchema).max(100),
  cashReturns: z.array(cashReturnSchema).max(10),
  notes: optionalText,
  sameUserOverrideReason: z.string().trim().max(1000).optional(),
});
export type SettleTripInput = z.infer<typeof settleTripSchema>;

export const settlementCorrectionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("line"),
    category: z.enum(TRIP_EXPENSE_CATEGORIES),
    paymentMethod: z.enum(TRIP_PAYMENT_METHODS).default("CASH"),
    currency,
    amount: signedMoney.refine((v) => Number(v) !== 0, "A correction cannot be zero."),
    receiptReference: z.string().trim().max(120).optional(),
    reason,
  }),
  z.object({
    kind: z.literal("cashReturn"),
    currency,
    amount: signedMoney.refine((v) => Number(v) !== 0, "A correction cannot be zero."),
    reason,
  }),
]);
export type SettlementCorrectionInput = z.infer<typeof settlementCorrectionSchema>;

export const costLineSchema = z.discriminatedUnion("basis", [
  z.object({ basis: z.literal(TRIP_COST_BASES[0]), category: z.enum(TRIP_COST_CATEGORIES), currency, amount: money, description: optionalText }),
  z.object({
    basis: z.literal(TRIP_COST_BASES[1]),
    category: z.enum(TRIP_COST_CATEGORIES),
    currency,
    quantity: money.refine((v) => Number(v) > 0, "Quantity must be more than zero."),
    unit: z.string().trim().min(1, "Give the unit, e.g. km.").max(20),
    rate: money,
    description: optionalText,
  }),
]);
export type CostLineInput = z.infer<typeof costLineSchema>;

export const allocationMethodSchema = z.object({ method: z.enum(COST_ALLOCATION_METHODS), reason });

export const tripListQuerySchema = z.object({
  status: z.enum(["PLANNED", "DEPARTED", "COMPLETED", "SETTLED", "CANCELLED", "OPEN", "UNSETTLED"]).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
});
