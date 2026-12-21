/**
 * Milestone 17A -- trip vocabulary shared by server and client (no Prisma
 * import, so client components can use it).
 */

export const TRIP_STATUSES = ["PLANNED", "DEPARTED", "COMPLETED", "SETTLED", "CANCELLED"] as const;
export type TripStatusValue = (typeof TRIP_STATUSES)[number];

export const TRIP_STATUS_LABELS: Record<TripStatusValue, string> = {
  PLANNED: "Planned",
  DEPARTED: "On the road",
  COMPLETED: "Returned – to settle",
  SETTLED: "Settled",
  CANCELLED: "Cancelled",
};

export const TRIP_STATUS_STYLES: Record<TripStatusValue, string> = {
  PLANNED: "bg-sky-50 text-sky-700",
  DEPARTED: "bg-amber-50 text-amber-700",
  COMPLETED: "bg-orange-50 text-orange-700",
  SETTLED: "bg-emerald-50 text-emerald-700",
  CANCELLED: "bg-gray-100 text-gray-500",
};

export const TRIP_EXPENSE_CATEGORIES = ["FUEL", "TOLLS", "MEALS", "ACCOMMODATION", "DRIVER_ALLOWANCE", "ASSISTANT_ALLOWANCE", "OTHER"] as const;
export type TripExpenseCategoryValue = (typeof TRIP_EXPENSE_CATEGORIES)[number];

export const TRIP_EXPENSE_LABELS: Record<TripExpenseCategoryValue, string> = {
  FUEL: "Fuel",
  TOLLS: "Tolls",
  DRIVER_ALLOWANCE: "Driver allowance",
  ASSISTANT_ALLOWANCE: "Assistant allowance",
  OTHER: "Other",
  MEALS: "Meals",
  ACCOMMODATION: "Accommodation",
};

export const TRIP_PAYMENT_METHODS = ["CASH", "FUEL_CARD"] as const;
export type TripPaymentMethodValue = (typeof TRIP_PAYMENT_METHODS)[number];

export const TRIP_PAYMENT_METHOD_LABELS: Record<TripPaymentMethodValue, string> = {
  CASH: "Cash (from the advance)",
  // The enum value stays FUEL_CARD (stored data, additive migrations only);
  // the business does not use fuel cards. It draws fuel on the COMPANY FUEL
  // ACCOUNT, which is what this payment method records: a real ACTUAL trip
  // cost that did not come out of the driver's cash advance.
  FUEL_CARD: "Company fuel account",
};

export const TRIP_COST_CATEGORIES = ["VEHICLE_RUNNING", "MAINTENANCE_ALLOCATION", "LOADING_LABOUR", "REFRIGERATION", "OTHER", "VEHICLE_HIRE"] as const;
export type TripCostCategoryValue = (typeof TRIP_COST_CATEGORIES)[number];

export const TRIP_COST_CATEGORY_LABELS: Record<TripCostCategoryValue, string> = {
  VEHICLE_RUNNING: "Vehicle running",
  MAINTENANCE_ALLOCATION: "Maintenance allocation",
  LOADING_LABOUR: "Loading labour",
  REFRIGERATION: "Refrigeration",
  OTHER: "Other",
  VEHICLE_HIRE: "Vehicle hire",
};

export const TRIP_COST_BASES = ["ACTUAL", "STANDARD"] as const;
export type TripCostBasisValue = (typeof TRIP_COST_BASES)[number];

export const COST_ALLOCATION_METHODS = ["PER_DROP_THEN_VALUE", "SALES_VALUE", "EQUAL_PER_ORDER", "QUANTITY_SINGLE_UNIT"] as const;
export type CostAllocationMethodValue = (typeof COST_ALLOCATION_METHODS)[number];

export const COST_ALLOCATION_LABELS: Record<CostAllocationMethodValue, string> = {
  PER_DROP_THEN_VALUE: "Per drop, then by sales value within the drop",
  SALES_VALUE: "By sales value",
  EQUAL_PER_ORDER: "Equal per order",
  QUANTITY_SINGLE_UNIT: "By quantity (one unit of measure only)",
};

/** Basis of a money figure. Never mixed silently: a figure built from more than one basis lists them. */
export const COST_BASIS_LABELS = {
  ADVANCE: "Advance (cash given, provisional)",
  ACTUAL: "Actual (settled or entered)",
  STANDARD: "Standard (quantity × rate)",
  MISSING: "Missing (no trip cost recorded)",
} as const;
export type CostBasisLabel = keyof typeof COST_BASIS_LABELS;

/** Advance line state, derived (lib/trips/cash.ts deriveAdvanceState). */
export const ADVANCE_STATES = ["ISSUED", "PENDING_APPROVAL", "NOT_ISSUED", "VOIDED"] as const;
export type AdvanceState = (typeof ADVANCE_STATES)[number];

export const ADVANCE_STATE_LABELS: Record<AdvanceState, string> = {
  ISSUED: "Issued",
  PENDING_APPROVAL: "Awaiting approval – not yet issued",
  NOT_ISSUED: "Not issued (approval refused or withdrawn)",
  VOIDED: "Voided",
};

export const TRIP_PAGE_SIZE = 10;
