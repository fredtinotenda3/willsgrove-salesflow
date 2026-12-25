import "server-only";
import { prisma } from "@/lib/prisma";
import { checkPasswordStrength, hashPassword, verifyPassword } from "@/lib/auth/password";
import { normalizeEmail } from "@/lib/auth/validation";
import { INVITE_TTL_MS, RESET_TTL_MS, hashPortalToken, looksLikePortalToken, newPortalToken } from "./core";
import { PORTAL_LINK_LIMIT, PORTAL_LOGIN_LIMIT, portalRateLimit } from "./rate-limit";

/**
 * Milestone 54 -- portal accounts. Staff (sales managers and administrators) invite one login per customer (branch)
 * and manage it; customers accept the link, choose a password and sign in. Email is not live yet, so the link is
 * shown once to the member of staff to pass on. Every change is audited.
 */

type Actor = { id: string; role: string };
type Fail = { ok: false; status: number; message: string };

export function mayManagePortal(actor: Actor): boolean {
  return actor.role === "SALES_MANAGER" || actor.role === "ADMINISTRATOR";
}
const forbidden: Fail = { ok: false, status: 403, message: "Only sales managers and administrators can manage customer portal logins." };

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

function linkFor(origin: string, kind: "INVITE" | "RESET", token: string) {
  return `${origin.replace(/\/$/, "")}/portal/${kind === "INVITE" ? "invite" : "reset"}/${token}`;
}

export type PortalAccountView = {
  id: string;
  email: string;
  name: string;
  status: "INVITED" | "ACTIVE" | "DISABLED";
  lastLoginAt: string | null;
  createdAt: string;
  openLink: { kind: "INVITE" | "RESET"; expiresAt: string } | null;
};

export async function portalAccountForCustomer(customerId: string): Promise<{ account: PortalAccountView | null; pricesVisible: boolean } | null> {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: {
      portalPricesVisible: true,
      portalAccount: {
        select: {
          id: true, email: true, name: true, status: true, lastLoginAt: true, createdAt: true,
          tokens: { where: { usedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" }, take: 1, select: { kind: true, expiresAt: true } },
        },
      },
    },
  });
  if (!customer) return null;
  const a = customer.portalAccount;
  return {
    pricesVisible: customer.portalPricesVisible,
    account: a
      ? { id: a.id, email: a.email, name: a.name, status: a.status, lastLoginAt: a.lastLoginAt?.toISOString() ?? null, createdAt: a.createdAt.toISOString(), openLink: a.tokens[0] ? { kind: a.tokens[0].kind, expiresAt: a.tokens[0].expiresAt.toISOString() } : null }
      : null,
  };
}

export async function invitePortalAccount(input: { customerId: string; email: string; name: string }, actor: Actor, origin: string): Promise<{ ok: true; accountId: string; link: string; expiresAt: string } | Fail> {
  if (!mayManagePortal(actor)) return forbidden;
  const email = normalizeEmail(input.email ?? "");
  const name = (input.name ?? "").trim();
  if (!EMAIL.test(email)) return { ok: false, status: 400, message: "Enter a valid email address." };
  if (name.length < 2 || name.length > 120) return { ok: false, status: 400, message: "Enter the contact's name." };
  const customer = await prisma.customer.findUnique({ where: { id: input.customerId }, select: { id: true, status: true, isDemo: true, portalAccount: { select: { id: true } } } });
  if (!customer) return { ok: false, status: 404, message: "Customer not found." };
  if (customer.status !== "ACTIVE") return { ok: false, status: 409, message: "This customer is inactive." };
  if (customer.portalAccount) return { ok: false, status: 409, message: "This customer already has a portal login. Send a new link or change its contact instead." };
  if (await prisma.portalAccount.findUnique({ where: { email }, select: { id: true } })) {
    return { ok: false, status: 409, message: "That email already has a portal login for another branch. Each branch needs its own email address." };
  }
  const { token, hash } = newPortalToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
  const account = await prisma.$transaction(async (tx) => {
    const a = await tx.portalAccount.create({ data: { customerId: customer.id, email, name, invitedById: actor.id }, select: { id: true } });
    await tx.portalToken.create({ data: { accountId: a.id, kind: "INVITE", tokenHash: hash, expiresAt, createdById: actor.id } });
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "PORTAL_ACCOUNT_INVITED", entityType: "PortalAccount", entityId: a.id, afterData: { customerId: customer.id, email, name, linkExpiresAt: expiresAt.toISOString() } } });
    return a;
  });
  return { ok: true, accountId: account.id, link: linkFor(origin, "INVITE", token), expiresAt: expiresAt.toISOString() };
}

/** A fresh invitation (not yet accepted) or password-reset (active) link. Any earlier unused link stops working. */
export async function issuePortalLink(accountId: string, actor: Actor, origin: string): Promise<{ ok: true; kind: "INVITE" | "RESET"; link: string; expiresAt: string } | Fail> {
  if (!mayManagePortal(actor)) return forbidden;
  const account = await prisma.portalAccount.findUnique({ where: { id: accountId }, select: { id: true, status: true, passwordHash: true } });
  if (!account) return { ok: false, status: 404, message: "Portal login not found." };
  if (account.status === "DISABLED") return { ok: false, status: 409, message: "This login is disabled. Enable it first." };
  const kind = account.passwordHash ? "RESET" : "INVITE";
  const { token, hash } = newPortalToken();
  const expiresAt = new Date(Date.now() + (kind === "INVITE" ? INVITE_TTL_MS : RESET_TTL_MS));
  await prisma.$transaction(async (tx) => {
    await tx.portalToken.updateMany({ where: { accountId, usedAt: null }, data: { usedAt: new Date() } });
    await tx.portalToken.create({ data: { accountId, kind, tokenHash: hash, expiresAt, createdById: actor.id } });
    await tx.auditEvent.create({ data: { actorId: actor.id, action: kind === "INVITE" ? "PORTAL_INVITE_REISSUED" : "PORTAL_RESET_LINK_ISSUED", entityType: "PortalAccount", entityId: accountId, afterData: { linkExpiresAt: expiresAt.toISOString() } } });
  });
  return { ok: true, kind, link: linkFor(origin, kind, token), expiresAt: expiresAt.toISOString() };
}

export async function setPortalAccountEnabled(accountId: string, enabled: boolean, actor: Actor): Promise<{ ok: true } | Fail> {
  if (!mayManagePortal(actor)) return forbidden;
  const account = await prisma.portalAccount.findUnique({ where: { id: accountId }, select: { id: true, status: true, passwordHash: true } });
  if (!account) return { ok: false, status: 404, message: "Portal login not found." };
  const next = enabled ? (account.passwordHash ? "ACTIVE" : "INVITED") : "DISABLED";
  if (account.status === next) return { ok: true };
  await prisma.$transaction(async (tx) => {
    await tx.portalAccount.update({ where: { id: accountId }, data: { status: next, disabledAt: enabled ? null : new Date() } });
    if (!enabled) {
      // Disabling signs the customer out everywhere and kills any open link.
      await tx.portalSession.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.portalToken.updateMany({ where: { accountId, usedAt: null }, data: { usedAt: new Date() } });
    }
    await tx.auditEvent.create({ data: { actorId: actor.id, action: enabled ? "PORTAL_ACCOUNT_ENABLED" : "PORTAL_ACCOUNT_DISABLED", entityType: "PortalAccount", entityId: accountId, beforeData: { status: account.status }, afterData: { status: next } } });
  });
  return { ok: true };
}

export async function updatePortalContact(accountId: string, input: { email: string; name: string }, actor: Actor): Promise<{ ok: true } | Fail> {
  if (!mayManagePortal(actor)) return forbidden;
  const email = normalizeEmail(input.email ?? "");
  const name = (input.name ?? "").trim();
  if (!EMAIL.test(email)) return { ok: false, status: 400, message: "Enter a valid email address." };
  if (name.length < 2 || name.length > 120) return { ok: false, status: 400, message: "Enter the contact's name." };
  const account = await prisma.portalAccount.findUnique({ where: { id: accountId }, select: { email: true, name: true } });
  if (!account) return { ok: false, status: 404, message: "Portal login not found." };
  const clash = await prisma.portalAccount.findUnique({ where: { email }, select: { id: true } });
  if (clash && clash.id !== accountId) return { ok: false, status: 409, message: "That email already has a portal login for another branch." };
  await prisma.$transaction(async (tx) => {
    await tx.portalAccount.update({ where: { id: accountId }, data: { email, name } });
    // A changed email address signs the old holder out.
    if (email !== account.email) await tx.portalSession.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "PORTAL_ACCOUNT_CONTACT_CHANGED", entityType: "PortalAccount", entityId: accountId, beforeData: account, afterData: { email, name } } });
  });
  return { ok: true };
}

export async function setPortalPricesVisible(customerId: string, visible: boolean, actor: Actor): Promise<{ ok: true } | Fail> {
  if (!mayManagePortal(actor)) return forbidden;
  const customer = await prisma.customer.findUnique({ where: { id: customerId }, select: { portalPricesVisible: true } });
  if (!customer) return { ok: false, status: 404, message: "Customer not found." };
  if (customer.portalPricesVisible === visible) return { ok: true };
  await prisma.$transaction([
    prisma.customer.update({ where: { id: customerId }, data: { portalPricesVisible: visible } }),
    prisma.auditEvent.create({ data: { actorId: actor.id, action: "PORTAL_PRICES_VISIBILITY_CHANGED", entityType: "Customer", entityId: customerId, beforeData: { portalPricesVisible: customer.portalPricesVisible }, afterData: { portalPricesVisible: visible } } }),
  ]);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------
// Customer side

export type LinkCheck = { ok: true; kind: "INVITE" | "RESET"; name: string; email: string } | { ok: false; message: string };
const BAD_LINK = "This link is not valid any more. Ask Willsgrove for a new one.";

/** Whether a link can still be used (the page shows the form only then). Never reveals why it cannot. */
export async function checkPortalLink(token: string, kind: "INVITE" | "RESET"): Promise<LinkCheck> {
  if (!looksLikePortalToken(token)) return { ok: false, message: BAD_LINK };
  const t = await prisma.portalToken.findUnique({ where: { tokenHash: hashPortalToken(token) }, select: { kind: true, usedAt: true, expiresAt: true, account: { select: { name: true, email: true, status: true } } } });
  if (!t || t.kind !== kind || t.usedAt || t.expiresAt.getTime() <= Date.now() || t.account.status === "DISABLED") return { ok: false, message: BAD_LINK };
  return { ok: true, kind, name: t.account.name, email: t.account.email };
}

/** Uses a link once: sets the password, activates the login, and returns the account to sign in. */
export async function acceptPortalLink(token: string, kind: "INVITE" | "RESET", password: string, ip: string): Promise<{ ok: true; accountId: string } | Fail> {
  const rate = await portalRateLimit(`link:${ip}`, PORTAL_LINK_LIMIT.perIp, PORTAL_LINK_LIMIT.windowMs);
  if (!rate.allowed) return { ok: false, status: 429, message: "Too many attempts. Please wait a few minutes." };
  if (!looksLikePortalToken(token)) return { ok: false, status: 400, message: BAD_LINK };
  const strength = checkPasswordStrength(password);
  if (!strength.ok) return { ok: false, status: 400, message: strength.message };
  const passwordHash = await hashPassword(password);
  const hash = hashPortalToken(token);
  return prisma.$transaction(async (tx) => {
    const t = await tx.portalToken.findUnique({ where: { tokenHash: hash }, select: { id: true, kind: true, usedAt: true, expiresAt: true, accountId: true, account: { select: { status: true } } } });
    if (!t || t.kind !== kind || t.usedAt || t.expiresAt.getTime() <= Date.now() || t.account.status === "DISABLED") return { ok: false as const, status: 400, message: BAD_LINK };
    // Single use, even under two simultaneous submissions: only one conditional update can win.
    const used = await tx.portalToken.updateMany({ where: { id: t.id, usedAt: null }, data: { usedAt: new Date() } });
    if (used.count !== 1) return { ok: false as const, status: 400, message: BAD_LINK };
    await tx.portalAccount.update({ where: { id: t.accountId }, data: { passwordHash, status: "ACTIVE" } });
    await tx.portalSession.updateMany({ where: { accountId: t.accountId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.auditEvent.create({ data: { actorId: null, action: kind === "INVITE" ? "PORTAL_INVITE_ACCEPTED" : "PORTAL_PASSWORD_RESET", entityType: "PortalAccount", entityId: t.accountId, afterData: { ip } } });
    return { ok: true as const, accountId: t.accountId };
  });
}

// A real bcrypt hash of a random value: comparing against it takes as long as a real check, so the response time does
// not reveal whether an email has a login.
const DUMMY_HASH = "$2b$12$4zCekVeWTRjaLi43NxQNoOPfuHf2EDQolrwnLBdssPE.XlBUl1AXa";

export async function verifyPortalLogin(emailRaw: string, password: string, ip: string): Promise<{ ok: true; accountId: string } | Fail> {
  const email = normalizeEmail(emailRaw ?? "");
  const [byAccount, byIp] = await Promise.all([
    portalRateLimit(`login:${email}`, PORTAL_LOGIN_LIMIT.perAccount, PORTAL_LOGIN_LIMIT.windowMs),
    portalRateLimit(`login-ip:${ip}`, PORTAL_LOGIN_LIMIT.perIp, PORTAL_LOGIN_LIMIT.windowMs),
  ]);
  if (!byAccount.allowed || !byIp.allowed) return { ok: false, status: 429, message: "Too many sign-in attempts. Please wait a few minutes." };
  const invalid: Fail = { ok: false, status: 401, message: "Incorrect email or password." };
  const account = EMAIL.test(email)
    ? await prisma.portalAccount.findUnique({ where: { email }, select: { id: true, passwordHash: true, status: true, customer: { select: { status: true } } } })
    : null;
  const passwordOk = await verifyPassword(typeof password === "string" ? password : "", account?.passwordHash ?? DUMMY_HASH);
  if (!account || !account.passwordHash || !passwordOk) return invalid;
  if (account.status !== "ACTIVE" || account.customer.status !== "ACTIVE") return { ok: false, status: 403, message: "This login is not active. Contact Willsgrove." };
  await prisma.portalAccount.update({ where: { id: account.id }, data: { lastLoginAt: new Date() } });
  return { ok: true, accountId: account.id };
}
