import { Prisma } from "@prisma/client";
import { z } from "zod";
import type { TripExpenseCategoryValue } from "@/lib/trips/constants";
import { litresText } from "@/lib/trips/despatch-core";

/**
 * Milestone 32 -- standard trip cash rates. Pure rules, no database, safe in
 * client components.
 *
 * A rate is a dated standard amount (USD) for one kind of trip cash: tolls on
 * a route, crew meals, or accommodation per night. Only APPROVED rates in date
 * fill Plan trip, and they only fill: every amount stays editable, and the
 * standard is kept beside the amount actually given so settlement can show
 * the difference. Nothing is ever zero-filled: a missing rate is reported as
 * missing.
 */

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export const RATE_KINDS = ["TOLLS", "TEAM_MEALS", "TEAM_MEALS_TRANSPORT", "ONE_PERSON_MEALS", "ACCOMMODATION"] as const;
export type RateKind = (typeof RATE_KINDS)[number];
export const MEAL_KINDS = ["TEAM_MEALS", "TEAM_MEALS_TRANSPORT", "ONE_PERSON_MEALS"] as const;
export type MealKind = (typeof MEAL_KINDS)[number];
export const RATE_STATUSES = ["DRAFT", "APPROVED", "RETIRED"] as const;
export type RateStatus = (typeof RATE_STATUSES)[number];

export const RATE_KIND_LABELS: Record<RateKind, string> = {
  TOLLS: "Tolls",
  TEAM_MEALS: "Team meals",
  TEAM_MEALS_TRANSPORT: "Team meals + transport",
  ONE_PERSON_MEALS: "Meals, one person",
  ACCOMMODATION: "Accommodation",
};

export const RATE_KIND_BASIS: Record<RateKind, string> = {
  TOLLS: "per trip on the route (return)",
  TEAM_MEALS: "per trip, driver with assistant(s)",
  TEAM_MEALS_TRANSPORT: "per trip, meals and local crew transport",
  ONE_PERSON_MEALS: "per trip, one person",
  ACCOMMODATION: "per night away",
};

/** The cash-line purpose a rate fills. */
export const RATE_KIND_CATEGORY: Record<RateKind, TripExpenseCategoryValue> = {
  TOLLS: "TOLLS",
  TEAM_MEALS: "MEALS",
  TEAM_MEALS_TRANSPORT: "MEALS",
  ONE_PERSON_MEALS: "MEALS",
  ACCOMMODATION: "ACCOMMODATION",
};

export const MAX_NIGHTS = 60;

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

const isoDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date such as 2026-04-01.")
  .refine((v) => isRealDate(v), "That date does not exist.");
const amount = z
  .string()
  .trim()
  .regex(/^\d{1,8}(\.\d{1,2})?$/, "Use a number with up to 2 decimals, e.g. 20 or 20.50.")
  .refine((v) => D(v).gt(0), "The amount must be more than zero.");
const optionalText = (max: number) => z.string().trim().max(max).optional().transform((v) => (v ? v : null));

export const routeInputSchema = z.object({
  name: z.string().trim().min(2, "Give the route a name, e.g. Marondera.").max(80),
  /** Comma-separated words found in delivery addresses on this route. The name is always a match term. */
  matchTerms: z.string().trim().max(500).optional().default(""),
  isActive: z.boolean().optional(),
  /** Milestone 60: absent = leave as is; "" = clear. */
  dieselLitres: litresText.optional(),
});
export type RouteInput = z.infer<typeof routeInputSchema>;

export const rateInputSchema = z
  .object({
    kind: z.enum(RATE_KINDS),
    routeId: z.string().min(1).nullable(),
    amountUsd: amount,
    validFrom: isoDate,
    validTo: isoDate.nullable().optional().transform((v) => v ?? null),
    note: optionalText(500),
    evidence: optionalText(500),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "TOLLS" && !v.routeId) ctx.addIssue({ code: "custom", path: ["routeId"], message: "Tolls are set per route: choose the route." });
    if (v.validTo && v.validTo < v.validFrom) ctx.addIssue({ code: "custom", path: ["validTo"], message: "The end date is before the start date." });
  });
export type RateInput = z.infer<typeof rateInputSchema>;

export const retireRateSchema = z.object({ reason: z.string().trim().min(3, "Give a reason.").max(500) });
export const approveRateSchema = z.object({}).strict();

// ---------------------------------------------------------------------------
// Dates (rates are dated by calendar day in Harare)
// ---------------------------------------------------------------------------

export const RATE_TIME_ZONE = "Africa/Harare";

function isRealDate(v: string): boolean {
  const [y, m, d] = v.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** The calendar day (YYYY-MM-DD) in Harare for an instant. */
export function rateDateFor(at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: RATE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDays(isoDay: string, days: number): string {
  const [y, m, d] = isoDay.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** "1 Apr 2026" */
export function formatDay(isoDay: string): string {
  const [y, m, d] = isoDay.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export type RouteView = { id: string; name: string; matchTerms: string[]; isActive: boolean; dieselLitres?: string | null };
export type RateView = { id: string; kind: RateKind; routeId: string | null; amountUsd: string; validFrom: string; validTo: string | null; status: RateStatus };

export function inDate(rate: Pick<RateView, "validFrom" | "validTo">, day: string): boolean {
  return rate.validFrom <= day && (rate.validTo === null || rate.validTo >= day);
}

/** Lower-case words, punctuation dropped, single spaces. */
export function normaliseText(v: string): string {
  return v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Match terms from the comma-separated box: normalised, de-duplicated, the route name always included. */
export function parseMatchTerms(name: string, raw: string): string[] {
  const terms = [name, ...raw.split(",")].map(normaliseText).filter((t) => t.length >= 3);
  return [...new Set(terms)].slice(0, 20);
}

// ---------------------------------------------------------------------------
// Resolving a rate
// ---------------------------------------------------------------------------

/**
 * The approved rate of this kind in date on `day`: the route's own rate when
 * it has one, otherwise the any-route rate (never for tolls, which are always
 * per route). Approved rates of one kind and route never overlap, so at most
 * one can match; if bad data ever lets two through, the later start wins.
 */
export function resolveRate(rates: readonly RateView[], kind: RateKind, routeId: string | null, day: string): RateView | null {
  const pick = (r: string | null) =>
    rates
      .filter((x) => x.status === "APPROVED" && x.kind === kind && x.routeId === r && inDate(x, day))
      .sort((a, b) => (a.validFrom < b.validFrom ? 1 : a.validFrom > b.validFrom ? -1 : a.id < b.id ? -1 : 1))[0] ?? null;
  if (routeId) {
    const own = pick(routeId);
    if (own) return own;
  }
  return kind === "TOLLS" ? null : pick(null);
}

// ---------------------------------------------------------------------------
// Suggesting routes from the drops
// ---------------------------------------------------------------------------

export type RouteSuggestion = { routeIds: string[]; matches: { routeId: string; places: string[] }[]; unmatched: string[] };

/**
 * Routes whose match terms appear (as whole words) in the delivery places on
 * the trip. Each place counts once. A place that matches no route is listed,
 * so the person can pick its route by hand. Inactive routes never match.
 */
export function suggestRoutes(routes: readonly RouteView[], places: readonly string[]): RouteSuggestion {
  const active = routes.filter((r) => r.isActive);
  const matches = new Map<string, Set<string>>();
  const unmatched: string[] = [];
  for (const place of [...new Set(places)]) {
    const text = ` ${normaliseText(place)} `;
    const hit = active.filter((r) => r.matchTerms.some((t) => t && text.includes(` ${t} `)));
    if (hit.length === 0) unmatched.push(place);
    for (const r of hit) matches.set(r.id, (matches.get(r.id) ?? new Set()).add(place));
  }
  const ordered = active.filter((r) => matches.has(r.id));
  return { routeIds: ordered.map((r) => r.id), matches: ordered.map((r) => ({ routeId: r.id, places: [...(matches.get(r.id) ?? [])] })), unmatched };
}

// ---------------------------------------------------------------------------
// Standard cash for a trip
// ---------------------------------------------------------------------------

export type StandardLine = {
  category: TripExpenseCategoryValue;
  kind: RateKind;
  rateId: string;
  routeId: string | null;
  unitAmount: string;
  quantity: number;
  amount: string;
  /** e.g. "Standard: Team meals $35.00 per trip (from 1 Apr 2026)" */
  source: string;
};

export type StandardCash = { lines: StandardLine[]; missing: string[]; notes: string[] };

export function describeRate(rate: RateView, routeName: string | null, quantity = 1): string {
  const where = routeName ? ` · ${routeName}` : "";
  const per = rate.kind === "ACCOMMODATION" ? ` x ${quantity} night${quantity === 1 ? "" : "s"}` : "";
  const period = rate.validTo ? `${formatDay(rate.validFrom)} to ${formatDay(rate.validTo)}` : `from ${formatDay(rate.validFrom)}`;
  return `Standard: ${RATE_KIND_LABELS[rate.kind]}${where} $${D(rate.amountUsd).toFixed(2)}${per} (${period})`;
}

/**
 * The standard cash lines for a trip:
 * - tolls once per chosen route (each route's own approved rate);
 * - meals once per trip, of the chosen kind. When a chosen route has its own
 *   meals rate (e.g. Honde, Muzarabani) that rate is used; across several such
 *   routes, the highest, because the furthest destination sets the day.
 *   Otherwise the any-route rate;
 * - accommodation per night away (route rate, highest across routes, else the
 *   any-route rate), only when nights > 0.
 * Fuel is never standard.
 */
export function buildStandardCash(args: { routeIds: readonly string[]; routes: readonly RouteView[]; rates: readonly RateView[]; day: string; meals: MealKind | null; nights: number }): StandardCash {
  const routeName = new Map(args.routes.map((r) => [r.id, r.name]));
  const routeIds = [...new Set(args.routeIds)].filter((id) => routeName.has(id));
  const lines: StandardLine[] = [];
  const missing: string[] = [];
  const notes: string[] = [];

  for (const routeId of routeIds) {
    const rate = resolveRate(args.rates, "TOLLS", routeId, args.day);
    if (!rate) missing.push(`No approved toll rate for ${routeName.get(routeId)} on ${formatDay(args.day)}.`);
    else lines.push(line(rate, routeId, routeName.get(routeId) ?? null, 1));
  }
  if (routeIds.length > 1) notes.push("Tolls are added once per route. If two routes share a tollgate, lower the total.");

  const routeSpecific = (kind: RateKind) => {
    const own = routeIds.map((id) => ({ id, rate: resolveRate(args.rates, kind, id, args.day) })).filter((x): x is { id: string; rate: RateView } => x.rate !== null && x.rate.routeId === x.id);
    own.sort((a, b) => D(b.rate.amountUsd).comparedTo(D(a.rate.amountUsd)));
    return own[0] ?? null;
  };

  if (args.meals) {
    const own = routeSpecific(args.meals);
    if (own) lines.push(line(own.rate, own.id, routeName.get(own.id) ?? null, 1));
    else {
      const any = resolveRate(args.rates, args.meals, null, args.day);
      if (any) lines.push(line(any, null, null, 1));
      else missing.push(`No approved ${RATE_KIND_LABELS[args.meals].toLowerCase()} rate on ${formatDay(args.day)}.`);
    }
  }

  const nights = Number.isInteger(args.nights) && args.nights > 0 ? Math.min(args.nights, MAX_NIGHTS) : 0;
  if (nights > 0) {
    const own = routeSpecific("ACCOMMODATION");
    const rate = own?.rate ?? resolveRate(args.rates, "ACCOMMODATION", null, args.day);
    if (rate) lines.push(line(rate, own?.id ?? null, own ? (routeName.get(own.id) ?? null) : null, nights));
    else missing.push(`No approved accommodation rate on ${formatDay(args.day)}: enter the overnight cash by hand.`);
  }
  return { lines, missing, notes };
}

function line(rate: RateView, routeId: string | null, routeName: string | null, quantity: number): StandardLine {
  const unit = D(rate.amountUsd);
  return {
    category: RATE_KIND_CATEGORY[rate.kind],
    kind: rate.kind,
    rateId: rate.id,
    routeId,
    unitAmount: unit.toFixed(2),
    quantity,
    amount: unit.times(quantity).toFixed(2),
    source: describeRate(rate, routeName, quantity),
  };
}

/** Standard amount for a rate and quantity, as the server stores it. */
export function standardAmountFor(rateAmountUsd: Prisma.Decimal.Value, quantity: Prisma.Decimal.Value): Prisma.Decimal {
  return D(rateAmountUsd).times(D(quantity)).toDecimalPlaces(4, Prisma.Decimal.ROUND_HALF_UP);
}

/** Quantity rule: accommodation counts whole nights (1..60); every other kind is once per trip. */
export function checkQuantity(kind: RateKind, quantity: Prisma.Decimal.Value): string | null {
  const q = D(quantity);
  if (kind === "ACCOMMODATION") return q.isInteger() && q.gte(1) && q.lte(MAX_NIGHTS) ? null : `Accommodation counts whole nights, 1 to ${MAX_NIGHTS}.`;
  return q.eq(1) ? null : `${RATE_KIND_LABELS[kind]} is once per trip.`;
}

// ---------------------------------------------------------------------------
// Approving a rate
// ---------------------------------------------------------------------------

export type ApprovalPlan = { ok: true; close: { id: string; validTo: string } | null } | { ok: false; message: string };

/**
 * Approving `candidate` against the approved rates of the same kind and route.
 * The one open-ended rate that started earlier is closed the day before the
 * candidate starts (a price change). Any other overlap is refused, naming the
 * rate, because two standards for the same day would be ambiguous.
 */
export function planApproval(candidate: Pick<RateView, "validFrom" | "validTo">, approved: readonly Pick<RateView, "id" | "validFrom" | "validTo" | "amountUsd">[]): ApprovalPlan {
  let close: { id: string; validTo: string } | null = null;
  const candTo = candidate.validTo ?? "9999-12-31";
  for (const r of approved) {
    const rTo = r.validTo ?? "9999-12-31";
    const overlaps = r.validFrom <= candTo && candidate.validFrom <= rTo;
    if (!overlaps) continue;
    if (r.validTo === null && r.validFrom < candidate.validFrom && close === null) {
      close = { id: r.id, validTo: addDays(candidate.validFrom, -1) };
      continue;
    }
    const period = r.validTo ? `${formatDay(r.validFrom)} to ${formatDay(r.validTo)}` : `from ${formatDay(r.validFrom)}`;
    return { ok: false, message: `An approved rate of $${D(r.amountUsd).toFixed(2)} already covers ${period}. Change the dates, or retire that rate first.` };
  }
  return { ok: true, close };
}

// ---------------------------------------------------------------------------
// Standard vs given vs actual (settlement)
// ---------------------------------------------------------------------------

export type VarianceRow = {
  category: TripExpenseCategoryValue;
  standard: string;
  given: string;
  /** Actual spend on the settlement; null until the trip is settled. */
  actual: string | null;
  givenVsStandard: string;
  actualVsStandard: string | null;
  /** Reasons typed when the amount given differed from the standard. */
  reasons: string[];
};

/**
 * Per purpose that has a standard on any issued USD advance line: the
 * standard, what was given, and (once settled) what was spent. Only issued
 * lines count; voided or pending lines are left out, like everywhere else.
 * Given counts every issued line of that purpose, including lines typed by
 * hand with no standard, so cash added on top shows as a difference. Spend
 * counts every settlement line of that purpose in USD, whoever paid.
 */
export function standardVariance(
  advances: readonly { purpose: TripExpenseCategoryValue; currency: string; amount: Prisma.Decimal.Value; state: string; standardAmount: Prisma.Decimal.Value | null; varianceReason: string | null }[],
  spend: readonly { category: TripExpenseCategoryValue; currency: string; amount: Prisma.Decimal.Value }[] | null
): VarianceRow[] {
  const issued = advances.filter((a) => a.state === "ISSUED" && a.currency === "USD");
  const categories = [...new Set(issued.filter((a) => a.standardAmount !== null).map((a) => a.purpose))];
  return categories.map((category) => {
    const rows = issued.filter((a) => a.purpose === category);
    const standard = rows.reduce((s, a) => (a.standardAmount === null ? s : s.plus(D(a.standardAmount))), D(0));
    const given = rows.reduce((s, a) => s.plus(D(a.amount)), D(0));
    const actual = spend === null ? null : spend.filter((l) => l.category === category && l.currency === "USD").reduce((s, l) => s.plus(D(l.amount)), D(0));
    return {
      category,
      standard: standard.toFixed(2),
      given: given.toFixed(2),
      actual: actual?.toFixed(2) ?? null,
      givenVsStandard: given.minus(standard).toFixed(2),
      actualVsStandard: actual === null ? null : actual.minus(standard).toFixed(2),
      reasons: rows.map((r) => r.varianceReason).filter((r): r is string => !!r),
    };
  });
}
