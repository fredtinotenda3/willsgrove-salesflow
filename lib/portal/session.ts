import "server-only";
import { createHmac } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

/**
 * Milestone 54 -- customer portal sessions, kept apart from staff sessions on every axis:
 *  - its own cookie (sf_portal), its own table (PortalSession), its own claim (psid) and audience;
 *  - its own signing key, derived from AUTH_SECRET with a fixed label, so a portal token can never verify as a
 *    staff token (lib/auth/session.ts reads `sid` with the raw secret) and a staff token never verifies here.
 * Every request re-checks the session, the account and the customer against the database.
 */

export const PORTAL_COOKIE_NAME = "sf_portal";
export const PORTAL_SESSION_LIFETIME_MS = 24 * 60 * 60 * 1000;
const AUDIENCE = "salesflow-customer-portal";
const ISSUER = "salesflow";

function portalKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 16) throw new Error("AUTH_SECRET is missing or too short.");
  return new Uint8Array(createHmac("sha256", secret).update("salesflow-portal-session-v1").digest());
}

export async function createPortalSession(params: { accountId: string; userAgent?: string | null; ipAddress?: string | null }): Promise<{ cookieValue: string; expiresAt: Date }> {
  const expiresAt = new Date(Date.now() + PORTAL_SESSION_LIFETIME_MS);
  const session = await prisma.portalSession.create({
    data: { accountId: params.accountId, expiresAt, userAgent: params.userAgent?.slice(0, 300) ?? null, ipAddress: params.ipAddress?.slice(0, 100) ?? null },
    select: { id: true },
  });
  const cookieValue = await new SignJWT({ psid: session.id })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(portalKey());
  return { cookieValue, expiresAt };
}

export type PortalPrincipal = {
  sessionId: string;
  accountId: string;
  accountName: string;
  email: string;
  customerId: string;
  customerName: string;
  pricesVisible: boolean;
};

export async function resolvePortalSession(cookieValue: string | undefined): Promise<PortalPrincipal | null> {
  if (!cookieValue) return null;
  let psid: string;
  try {
    const { payload } = await jwtVerify(cookieValue, portalKey(), { audience: AUDIENCE, issuer: ISSUER });
    if (typeof payload.psid !== "string" || payload.psid.length === 0) return null;
    psid = payload.psid;
  } catch {
    return null;
  }
  const s = await prisma.portalSession.findUnique({
    where: { id: psid },
    select: {
      id: true,
      expiresAt: true,
      revokedAt: true,
      account: { select: { id: true, name: true, email: true, status: true, customer: { select: { id: true, name: true, status: true, portalPricesVisible: true } } } },
    },
  });
  if (!s || s.revokedAt || s.expiresAt.getTime() <= Date.now()) return null;
  if (s.account.status !== "ACTIVE" || s.account.customer.status !== "ACTIVE") return null;
  return {
    sessionId: s.id,
    accountId: s.account.id,
    accountName: s.account.name,
    email: s.account.email,
    customerId: s.account.customer.id,
    customerName: s.account.customer.name,
    pricesVisible: s.account.customer.portalPricesVisible,
  };
}

export async function revokePortalSession(sessionId: string): Promise<void> {
  await prisma.portalSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export function setPortalCookie(response: NextResponse, value: string, expiresAt: Date): void {
  response.cookies.set(PORTAL_COOKIE_NAME, value, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", expires: expiresAt });
}

export function clearPortalCookie(response: NextResponse): void {
  response.cookies.set(PORTAL_COOKIE_NAME, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: 0 });
}
