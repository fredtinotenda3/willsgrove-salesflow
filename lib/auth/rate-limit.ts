import "server-only";
import { prisma } from "@/lib/prisma";

/**
 * Milestone 72 -- the one attempt limiter, for staff and portal alike. Attempts are kept in the database, so the limit
 * holds across every server instance (Vercel runs many) and across restarts; the earlier in-memory version did not.
 *
 * Counting and recording happen under a lock on the key, so requests sent at the same moment cannot all slip through.
 * The table (PortalAuthAttempt, Milestone 54) holds only a key and a time, and is emptied after a day.
 */
export type RateLimitResult = { allowed: boolean; retryAfterSeconds: number };
const KEEP_MS = 24 * 60 * 60 * 1000;

/** Records one attempt for `key` and says whether it is within `limit` attempts per `windowMs`. A refused attempt is not recorded. */
export async function takeAttempt(key: string, limit: number, windowMs: number): Promise<RateLimitResult> {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    const now = Date.now();
    const recent = await tx.portalAuthAttempt.findMany({ where: { key, createdAt: { gte: new Date(now - windowMs) } }, orderBy: { createdAt: "desc" }, select: { createdAt: true }, take: limit });
    if (recent.length >= limit) {
      // Free again when the oldest of the last `limit` attempts leaves the window.
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent.at(-1)!.createdAt.getTime() + windowMs - now) / 1000)) };
    }
    await tx.portalAuthAttempt.create({ data: { key } });
    return { allowed: true, retryAfterSeconds: 0 };
  });
  if (Math.random() < 0.02) await prisma.portalAuthAttempt.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - KEEP_MS) } } }).catch(() => undefined);
  return result;
}

const WINDOW_MS = 10 * 60 * 1000;
/**
 * Staff sign-in, per 10 minutes. `pair` is the everyday limit: one person at one place. `ip` stops one computer trying
 * many people (it is higher because an office shares one address). `email` stops many computers trying one person.
 */
export const LOGIN_RATE_LIMIT = { pair: 8, ip: 60, email: 30, windowMs: WINDOW_MS };

const pairKey = (ip: string, email: string) => `staff-login:${ip}:${email.trim().toLowerCase()}`;

export async function takeLoginAttempt(ip: string, email: string): Promise<RateLimitResult> {
  for (const [key, limit] of [
    [pairKey(ip, email), LOGIN_RATE_LIMIT.pair],
    [`staff-login-ip:${ip}`, LOGIN_RATE_LIMIT.ip],
    [`staff-login-email:${email.trim().toLowerCase()}`, LOGIN_RATE_LIMIT.email],
  ] as const) {
    const r = await takeAttempt(key, limit, WINDOW_MS);
    if (!r.allowed) return r;
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

/** After a correct password the person's own count starts again. The other two counts stay. Never blocks a sign-in. */
export async function clearLoginAttempts(ip: string, email: string): Promise<void> {
  await prisma.portalAuthAttempt.deleteMany({ where: { key: pairKey(ip, email) } }).catch((error) => console.error("Clearing sign-in attempts failed:", error));
}
