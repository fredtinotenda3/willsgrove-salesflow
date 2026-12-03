/** Milestone 17B -- cost import fields (no runtime dependencies; safe in client components). */

export const COST_IMPORT_FIELDS = ["itemCode", "unitCost", "currency", "unitOfMeasure", "effectiveFrom", "note"] as const;
export type CostImportField = (typeof COST_IMPORT_FIELDS)[number];
export type CostColumnMapping = Partial<Record<CostImportField, number>>;

export const COST_IMPORT_FIELD_LABELS: Record<CostImportField, string> = {
  itemCode: "Item code (required)",
  unitCost: "Unit cost (required)",
  currency: "Currency",
  unitOfMeasure: "Unit of measure",
  effectiveFrom: "Effective from",
  note: "Note",
};
