import "server-only";

/** Milestone 54 -- the portal's limits. The limiter itself is shared with staff sign-in (lib/auth/rate-limit.ts). */
export { takeAttempt as portalRateLimit } from "@/lib/auth/rate-limit";

export const PORTAL_LOGIN_LIMIT = { perAccount: 8, perIp: 30, windowMs: 15 * 60 * 1000 };
export const PORTAL_LINK_LIMIT = { perIp: 20, windowMs: 15 * 60 * 1000 };
