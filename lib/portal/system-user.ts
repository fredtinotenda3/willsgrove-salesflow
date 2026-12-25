/**
 * Milestone 54/55 -- the INACTIVE user that portal orders and portal uploads are recorded under (it can never sign
 * in). Its email identifies a customer's portal upload anywhere in staff code without importing the portal modules.
 */
export const PORTAL_SYSTEM_EMAIL = "customer-portal@system.salesflow.invalid";

/** Prisma filter: documents uploaded by staff, i.e. not by the customer portal. */
export const NOT_PORTAL_UPLOAD = { uploadedBy: { email: { not: PORTAL_SYSTEM_EMAIL } } } as const;
