/**
 * Milestone 55 -- wording shown beside a line from the customer's file that needs their choice. No imports: the
 * browser components use it, so it must not pull in server code (lib/portal/core.ts uses node:crypto).
 */
export type UploadLineReason = "NO_MATCH" | "UNSURE_MATCH" | "QUANTITY" | "UNIT" | "DUPLICATE";

export const UPLOAD_REASON_TEXT: Record<UploadLineReason, string> = {
  NO_MATCH: "We could not find this product. Choose it, or leave the line out.",
  UNSURE_MATCH: "We are not sure which product this is. Choose the right one.",
  QUANTITY: "The quantity could not be read. Check it.",
  UNIT: "Your file uses a different unit from the one we sell in. Check the quantity.",
  DUPLICATE: "This product is already on the order from another line. Add this quantity to it, or leave it out.",
};
