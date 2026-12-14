import "server-only";
import type { NextRequest } from "next/server";
import { verifyCsrfOrigin } from "@/lib/auth/csrf";
import { getCurrentUser } from "@/lib/auth/current-user";
import { prisma } from "@/lib/prisma";
import { hasPricePermission, type PriceActor } from "@/lib/pricing/access";

/**
 * Milestone 20 -- the one guard every Prices route uses. The permission is
 * re-read from the database on every request (never trusted from the page),
 * and a change is refused unless the request comes from this site (CSRF).
 */
export async function loadPriceActor(userId: string): Promise<PriceActor | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, canManagePrices: true, status: true } });
  if (!user || user.status !== "ACTIVE") return null;
  return user;
}

export type PriceGuard = { ok: true; actor: PriceActor; canEdit: boolean } | { ok: false; response: Response };

/** `need: "read"` = any signed-in user (selling prices); `"edit"` = the prices permission. */
export async function guardPrices(request: NextRequest | null, need: "read" | "edit"): Promise<PriceGuard> {
  if (need === "edit" && request) {
    const csrf = verifyCsrfOrigin(request);
    if (!csrf.ok) return { ok: false, response: Response.json({ success: false, message: csrf.message }, { status: 403 }) };
  }
  const user = await getCurrentUser();
  if (!user) return { ok: false, response: Response.json({ success: false, message: "Authentication required." }, { status: 401 }) };
  const actor = await loadPriceActor(user.id);
  if (!actor) return { ok: false, response: Response.json({ success: false, message: "Your account is not active." }, { status: 403 }) };
  const canEdit = hasPricePermission(actor);
  if (need === "edit" && !canEdit) {
    return { ok: false, response: Response.json({ success: false, message: "Only a sales manager, an administrator or a user allowed to manage prices can change prices." }, { status: 403 }) };
  }
  return { ok: true, actor, canEdit };
}
