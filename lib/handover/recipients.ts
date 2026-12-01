/**
 * Where SAP Invoice Handover files go. The invoicing team's mailbox is the
 * one-click default on the order page; NEXT_PUBLIC_SAP_INVOICING_EMAIL
 * overrides it per deployment (e.g. a test mailbox on a staging site).
 * Client-safe: no server imports.
 */
export const SAP_INVOICING_EMAIL = (process.env.NEXT_PUBLIC_SAP_INVOICING_EMAIL || "invoicing@willsgrove.co.zw").trim();
