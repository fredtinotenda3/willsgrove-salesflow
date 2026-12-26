import "server-only";
import { Prisma } from "@prisma/client";
import { prisma, type PrismaTransactionClient } from "@/lib/prisma";
import { TRANSACTION_OPTIONS } from "@/lib/orders";
import type { AuthenticatedUser } from "@/lib/auth/session";
import type { MutationResult } from "@/lib/reporting/management-mutation";
import {
  RATE_KIND_CATEGORY,
  checkQuantity,
  inDate,
  parseMatchTerms,
  planApproval,
  rateDateFor,
  standardAmountFor,
  type RateInput,
  type RateKind,
  type RateStatus,
  type RateView,
  type RouteInput,
  type RouteView,
} from "@/lib/trips/rates-core";
import type { TripExpenseCategoryValue } from "@/lib/trips/constants";

/**
 * Milestone 32 -- storage of standard trip cash rates and routes.
 *
 * Who does what: sales managers and administrators propose and edit DRAFT
 * rates and maintain routes (the management guard on every route handler);
 * only an ADMINISTRATOR approves or retires a rate. An approved rate is never
 * edited -- a new rate with a later start replaces it. Every change is
 * audited with before and after values.
 */

const toDay = (d: Date) => d.toISOString().slice(0, 10);
const fromDay = (s: string) => new Date(`${s}T00:00:00.000Z`);
const APPROVE_LOCK = 832_001; // pg_advisory_xact_lock key: one approval at a time
// READ COMMITTED on purpose: each statement after the lock sees what the previous holder committed.
const LOCKED_TX = { ...TRANSACTION_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

function toView(r: { id: string; kind: string; routeId: string | null; amountUsd: Prisma.Decimal; validFrom: Date; validTo: Date | null; status: string }): RateView {
  return { id: r.id, kind: r.kind as RateKind, routeId: r.routeId, amountUsd: r.amountUsd.toFixed(2), validFrom: toDay(r.validFrom), validTo: r.validTo ? toDay(r.validTo) : null, status: r.status as RateStatus };
}

const isAdmin = (user: Pick<AuthenticatedUser, "role">) => user.role === "ADMINISTRATOR";

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export async function listRoutes(): Promise<RouteView[]> {
  const rows = await prisma.tripRoute.findMany({ orderBy: [{ isActive: "desc" }, { name: "asc" }], select: routeSelect });
  return rows.map(toRouteView);
}

const routeSelect = { id: true, name: true, matchTerms: true, isActive: true, dieselLitres: true } as const;
const toRouteView = (r: { id: string; name: string; matchTerms: string[]; isActive: boolean; dieselLitres: Prisma.Decimal | null }): RouteView => ({ ...r, dieselLitres: r.dieselLitres?.toFixed(1) ?? null });

export type RateRow = RateView & { routeName: string | null; note: string | null; evidence: string | null; createdBy: string; approvedBy: string | null; approvedAt: string | null; retiredBy: string | null; retireReason: string | null; usedOnLines: number };

export const RATES_PAGE_SIZE = 20;

export async function listRates(args: { status: RateStatus | "ALL"; page: number }): Promise<{ rows: RateRow[]; total: number; counts: Record<RateStatus, number> }> {
  const where: Prisma.TripCashRateWhereInput = args.status === "ALL" ? {} : { status: args.status };
  const [total, rows, grouped] = await Promise.all([
    prisma.tripCashRate.count({ where }),
    prisma.tripCashRate.findMany({
      where,
      orderBy: [{ status: "asc" }, { kind: "asc" }, { route: { name: "asc" } }, { validFrom: "desc" }, { id: "asc" }],
      skip: (args.page - 1) * RATES_PAGE_SIZE,
      take: RATES_PAGE_SIZE,
      include: { route: { select: { name: true } }, _count: { select: { advances: true } } },
    }),
    prisma.tripCashRate.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);
  const userIds = [...new Set(rows.flatMap((r) => [r.createdById, r.approvedById, r.retiredById]).filter((v): v is string => !!v))];
  const names = new Map((await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const counts: Record<RateStatus, number> = { DRAFT: 0, APPROVED: 0, RETIRED: 0 };
  for (const g of grouped) counts[g.status as RateStatus] = g._count._all;
  return {
    total,
    counts,
    rows: rows.map((r) => ({
      ...toView(r),
      routeName: r.route?.name ?? null,
      note: r.note,
      evidence: r.evidence,
      createdBy: names.get(r.createdById) ?? "unknown",
      approvedBy: r.approvedById ? (names.get(r.approvedById) ?? "unknown") : null,
      approvedAt: r.approvedAt?.toISOString() ?? null,
      retiredBy: r.retiredById ? (names.get(r.retiredById) ?? "unknown") : null,
      retireReason: r.retireReason,
      usedOnLines: r._count.advances,
    })),
  };
}

/** For Plan trip: active routes, and the approved rates that are in date now or start later (a planned departure can be ahead). */
export async function loadPlanRates(): Promise<{ routes: RouteView[]; rates: RateView[]; today: string }> {
  const today = rateDateFor(new Date());
  const [routes, rates] = await Promise.all([
    prisma.tripRoute.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: routeSelect }),
    prisma.tripCashRate.findMany({ where: { status: "APPROVED", OR: [{ validTo: null }, { validTo: { gte: fromDay(today) } }] }, select: { id: true, kind: true, routeId: true, amountUsd: true, validFrom: true, validTo: true, status: true } }),
  ]);
  return { routes: routes.map(toRouteView), rates: rates.map(toView), today };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export async function saveRoute(routeId: string | null, input: RouteInput, actor: AuthenticatedUser): Promise<MutationResult<{ id: string }>> {
  const name = input.name.replace(/\s+/g, " ").trim();
  const matchTerms = parseMatchTerms(name, input.matchTerms);
  const clash = await prisma.tripRoute.findFirst({ where: { name: { equals: name, mode: "insensitive" }, ...(routeId ? { id: { not: routeId } } : {}) }, select: { id: true } });
  if (clash) return { ok: false, status: 409, message: `A route called "${name}" already exists.` };
  try {
    return await prisma.$transaction(async (tx) => {
      if (routeId) {
        const before = await tx.tripRoute.findUnique({ where: { id: routeId }, select: { name: true, matchTerms: true, isActive: true, dieselLitres: true } });
        if (!before) return { ok: false as const, status: 404, message: "Route not found." };
        const previous = before.dieselLitres?.toFixed(1) ?? null;
        const after = { name, matchTerms, isActive: input.isActive ?? before.isActive, dieselLitres: input.dieselLitres === undefined ? previous : input.dieselLitres || null };
        await tx.tripRoute.update({ where: { id: routeId }, data: { ...after, updatedById: actor.id } });
        await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_ROUTE_UPDATED", entityType: "TripRoute", entityId: routeId, beforeData: { ...before, dieselLitres: previous }, afterData: after } });
        return { ok: true as const, id: routeId };
      }
      const created = await tx.tripRoute.create({ data: { name, matchTerms, isActive: input.isActive ?? true, dieselLitres: input.dieselLitres || null, createdById: actor.id, updatedById: actor.id }, select: { id: true } });
      await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_ROUTE_CREATED", entityType: "TripRoute", entityId: created.id, afterData: { name, matchTerms, dieselLitres: input.dieselLitres || null } } });
      return { ok: true as const, id: created.id };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { ok: false, status: 409, message: `A route called "${name}" already exists.` };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Rates
// ---------------------------------------------------------------------------

function rateData(input: RateInput) {
  return {
    kind: input.kind,
    routeId: input.routeId,
    amountUsd: new Prisma.Decimal(input.amountUsd),
    validFrom: fromDay(input.validFrom),
    validTo: input.validTo ? fromDay(input.validTo) : null,
    note: input.note,
    evidence: input.evidence,
  };
}

const snapshot = (r: { kind: string; routeId: string | null; amountUsd: Prisma.Decimal; validFrom: Date; validTo: Date | null; status: string; note?: string | null }) => ({
  kind: r.kind,
  routeId: r.routeId,
  amountUsd: r.amountUsd.toFixed(2),
  validFrom: toDay(r.validFrom),
  validTo: r.validTo ? toDay(r.validTo) : null,
  status: r.status,
  note: r.note ?? null,
});

async function checkRoute(tx: PrismaTransactionClient, routeId: string | null): Promise<string | null> {
  if (!routeId) return null;
  const route = await tx.tripRoute.findUnique({ where: { id: routeId }, select: { isActive: true } });
  if (!route) return "Route not found.";
  if (!route.isActive) return "That route is switched off. Switch it on first.";
  return null;
}

/** A new rate always starts as DRAFT: it fills nothing until an administrator approves it. */
export async function createRate(input: RateInput, actor: AuthenticatedUser): Promise<MutationResult<{ id: string }>> {
  return prisma.$transaction(async (tx) => {
    const routeError = await checkRoute(tx, input.routeId);
    if (routeError) return { ok: false as const, status: 400, message: routeError };
    const created = await tx.tripCashRate.create({ data: { ...rateData(input), status: "DRAFT", createdById: actor.id, updatedById: actor.id } });
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_CASH_RATE_CREATED", entityType: "TripCashRate", entityId: created.id, afterData: snapshot(created) } });
    return { ok: true as const, id: created.id };
  });
}

/** Only a DRAFT can be edited. */
export async function updateRate(rateId: string, input: RateInput, actor: AuthenticatedUser): Promise<MutationResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "TripCashRate" WHERE "id" = ${rateId} FOR UPDATE`;
    const before = await tx.tripCashRate.findUnique({ where: { id: rateId } });
    if (!before) return { ok: false as const, status: 404, message: "Rate not found." };
    if (before.status !== "DRAFT") return { ok: false as const, status: 409, message: "Only a draft can be edited. To change an approved rate, add a new rate with the date the change starts." };
    const routeError = await checkRoute(tx, input.routeId);
    if (routeError) return { ok: false as const, status: 400, message: routeError };
    const after = await tx.tripCashRate.update({ where: { id: rateId }, data: { ...rateData(input), updatedById: actor.id } });
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_CASH_RATE_UPDATED", entityType: "TripCashRate", entityId: rateId, beforeData: snapshot(before), afterData: snapshot(after) } });
    return { ok: true as const };
  });
}

/** Only a DRAFT can be deleted (it was never used). Approved rates are retired instead. */
export async function deleteDraftRate(rateId: string, actor: AuthenticatedUser): Promise<MutationResult> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "TripCashRate" WHERE "id" = ${rateId} FOR UPDATE`;
    const before = await tx.tripCashRate.findUnique({ where: { id: rateId } });
    if (!before) return { ok: false as const, status: 404, message: "Rate not found." };
    if (before.status !== "DRAFT") return { ok: false as const, status: 409, message: "Only a draft can be deleted. Retire an approved rate instead." };
    await tx.tripCashRate.delete({ where: { id: rateId } });
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_CASH_RATE_DELETED", entityType: "TripCashRate", entityId: rateId, beforeData: snapshot(before) } });
    return { ok: true as const };
  });
}

/**
 * ADMINISTRATOR only. Serialised by an advisory lock so two approvals cannot
 * both pass the overlap check. The open-ended predecessor (same kind and
 * route, earlier start) is closed the day before; any other overlap refuses.
 */
export async function approveRate(rateId: string, actor: AuthenticatedUser): Promise<MutationResult<{ closedRateId: string | null }>> {
  if (!isAdmin(actor)) return { ok: false, status: 403, message: "Only an administrator can approve a standard rate." };
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${APPROVE_LOCK})`;
    const rate = await tx.tripCashRate.findUnique({ where: { id: rateId } });
    if (!rate) return { ok: false as const, status: 404, message: "Rate not found." };
    if (rate.status !== "DRAFT") return { ok: false as const, status: 409, message: `This rate is already ${rate.status.toLowerCase()}.` };
    const routeError = await checkRoute(tx, rate.routeId);
    if (routeError) return { ok: false as const, status: 409, message: routeError };
    const approved = await tx.tripCashRate.findMany({ where: { kind: rate.kind, routeId: rate.routeId, status: "APPROVED" }, select: { id: true, kind: true, routeId: true, amountUsd: true, validFrom: true, validTo: true, status: true } });
    const plan = planApproval(toView(rate), approved.map(toView));
    if (!plan.ok) return { ok: false as const, status: 409, message: plan.message };
    if (plan.close) {
      const prev = approved.find((a) => a.id === plan.close!.id)!;
      await tx.tripCashRate.update({ where: { id: prev.id }, data: { validTo: fromDay(plan.close.validTo), updatedById: actor.id } });
      await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_CASH_RATE_CLOSED", entityType: "TripCashRate", entityId: prev.id, beforeData: snapshot(prev), afterData: { ...snapshot(prev), validTo: plan.close.validTo, replacedBy: rate.id } } });
    }
    const after = await tx.tripCashRate.update({ where: { id: rateId }, data: { status: "APPROVED", approvedById: actor.id, approvedAt: new Date(), updatedById: actor.id } });
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_CASH_RATE_APPROVED", entityType: "TripCashRate", entityId: rateId, beforeData: snapshot(rate), afterData: { ...snapshot(after), proposedById: rate.createdById, closedRateId: plan.close?.id ?? null } } });
    return { ok: true as const, closedRateId: plan.close?.id ?? null };
  }, LOCKED_TX);
}

/** ADMINISTRATOR only. Stops an approved rate filling new trips; lines already filled from it keep it. */
export async function retireRate(rateId: string, reason: string, actor: AuthenticatedUser): Promise<MutationResult> {
  if (!isAdmin(actor)) return { ok: false, status: 403, message: "Only an administrator can retire a standard rate." };
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${APPROVE_LOCK})`;
    const rate = await tx.tripCashRate.findUnique({ where: { id: rateId } });
    if (!rate) return { ok: false as const, status: 404, message: "Rate not found." };
    if (rate.status !== "APPROVED") return { ok: false as const, status: 409, message: rate.status === "DRAFT" ? "A draft is deleted, not retired." : "This rate is already retired." };
    const after = await tx.tripCashRate.update({ where: { id: rateId }, data: { status: "RETIRED", retiredById: actor.id, retiredAt: new Date(), retireReason: reason, updatedById: actor.id } });
    await tx.auditEvent.create({ data: { actorId: actor.id, action: "TRIP_CASH_RATE_RETIRED", entityType: "TripCashRate", entityId: rateId, beforeData: snapshot(rate), afterData: { ...snapshot(after), reason } } });
    return { ok: true as const };
  }, LOCKED_TX);
}

// ---------------------------------------------------------------------------
// Advance lines filled from a standard
// ---------------------------------------------------------------------------

export class StandardRateError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type StandardOnLine = { standardRateId: string; standardQuantity: Prisma.Decimal; standardAmount: Prisma.Decimal };

/**
 * Checks, on the server, every advance line that claims a standard: the rate
 * exists, is APPROVED and in date on `day`, fills this purpose, the quantity
 * fits the kind, and the line is in USD. The standard amount is worked out
 * here from the stored rate -- never taken from the browser.
 */
export async function resolveLineStandards(
  tx: PrismaTransactionClient,
  lines: readonly { purpose: TripExpenseCategoryValue; currency: string; standardRateId?: string; standardQuantity?: string }[],
  day: string
): Promise<(StandardOnLine | null)[]> {
  const ids = [...new Set(lines.map((l) => l.standardRateId).filter((v): v is string => !!v))];
  if (ids.length === 0) return lines.map(() => null);
  const rates = new Map((await tx.tripCashRate.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, routeId: true, amountUsd: true, validFrom: true, validTo: true, status: true } })).map((r) => [r.id, r]));
  return lines.map((l) => {
    if (!l.standardRateId) return null;
    const rate = rates.get(l.standardRateId);
    if (!rate) throw new StandardRateError(409, "A standard rate on this plan no longer exists. Reload the page and fill the standard cash again.");
    const view = toView(rate);
    if (view.status !== "APPROVED" || !inDate(view, day)) throw new StandardRateError(409, "A standard rate on this plan is not approved for the trip date any more. Reload the page and fill the standard cash again.");
    if (RATE_KIND_CATEGORY[view.kind] !== l.purpose) throw new StandardRateError(400, "A cash line's purpose does not match the standard it was filled from. Fill the standard cash again.");
    if (l.currency !== "USD") throw new StandardRateError(400, "Standard rates are in USD: a line filled from one must be in USD.");
    const quantity = new Prisma.Decimal(l.standardQuantity ?? "1");
    const problem = checkQuantity(view.kind, quantity);
    if (problem) throw new StandardRateError(400, problem);
    return { standardRateId: rate.id, standardQuantity: quantity, standardAmount: standardAmountFor(rate.amountUsd, quantity) };
  });
}
