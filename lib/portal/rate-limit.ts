import "server-only";
import { prisma } from "@/lib/prisma";

/**
 * Milestone 54 -- rate limiting stored in the database, so it holds across server instances (Vercel runs many; the
 * in-memory limiter in lib/auth/rate-limit.ts does not). Records the attempt and says whether it is within the limit.
 */
export async function portalRateLimit(key: string, limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const since = new Date(Date.now() - windowMs);
  const recent = await prisma.portalAuthAttempt.findMany({ where: { key, createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, select: { createdAt: true }, take: limit });
  if (recent.length >= limit) {
    const oldest = recent[0]!.createdAt.getTime();
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - Date.now()) / 1000)) };
  }
  await prisma.portalAuthAttempt.create({ data: { key } });
  if (Math.random() < 0.02) await prisma.portalAuthAttempt.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } }).catch(() => undefined);
  return { allowed: true, retryAfterSeconds: 0 };
}

export const PORTAL_LOGIN_LIMIT = { perAccount: 8, perIp: 30, windowMs: 15 * 60 * 1000 };
export const PORTAL_LINK_LIMIT = { perIp: 20, windowMs: 15 * 60 * 1000 };
