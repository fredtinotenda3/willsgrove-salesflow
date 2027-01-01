import { addDays, addMonths, dayLabel, localDate, monthStartOf, percentChange, type DirectorView } from "@/lib/director/period";

/**
 * Milestone 92 -- the Director page in rules: which earlier period to compare with, how long an order has waited, and
 * what needs a decision first. Pure: no database, no clock of its own.
 */

/** The four places an accepted order can wait, in order, with the days after which it is late and who moves it on. */
export const WAITING_STEPS = [
  { key: "RECEIVED", name: "Received", lateAfterDays: 1, href: "/orders?view=RECEIVED", problem: "not sent to invoicing", action: "Check them and send them to invoicing." },
  { key: "TO_COMPARE", name: "To compare", lateAfterDays: 2, href: "/invoicing", problem: "waiting for their SAP invoice", action: "Upload the invoices and compare." },
  { key: "READY_TO_DISPATCH", name: "Ready to dispatch", lateAfterDays: 1, href: "/orders?view=READY_TO_DISPATCH", problem: "invoiced but still here", action: "Put them on a trip." },
  { key: "DISPATCHED", name: "Out for delivery", lateAfterDays: 2, href: "/deliveries", problem: "left, with no delivery recorded", action: "Call the driver and record the delivery." },
] as const;
export type WaitingStep = (typeof WAITING_STEPS)[number]["key"];

/** Whole days waited. Four bands, always all four, so an empty one is seen to be empty. */
export const AGE_BANDS = [
  { key: "0", name: "Under 1 day", from: 0, to: 1 },
  { key: "1", name: "1 to 2 days", from: 1, to: 3 },
  { key: "3", name: "3 to 7 days", from: 3, to: 8 },
  { key: "8", name: "Over 7 days", from: 8, to: Infinity },
] as const;
export type AgeBand = (typeof AGE_BANDS)[number]["key"];

export type WaitingOrder = { id: string; reference: string; customer: string; step: WaitingStep; since: Date; /** USD at order prices; null when another currency or a line has no price. */ value: number | null };
export type AgedOrder = WaitingOrder & { days: number; band: AgeBand; late: boolean };

const HOUR = 3_600_000;
export const daysWaited = (since: Date, now: Date) => Math.max(0, Math.floor((now.getTime() - since.getTime()) / (24 * HOUR)));

export function ageOrders(orders: readonly WaitingOrder[], now: Date): AgedOrder[] {
  return orders
    .map((o) => {
      const days = daysWaited(o.since, now);
      const step = WAITING_STEPS.find((s) => s.key === o.step)!;
      return { ...o, days, band: AGE_BANDS.find((b) => days >= b.from && days < b.to)!.key, late: now.getTime() - o.since.getTime() > step.lateAfterDays * 24 * HOUR };
    })
    .sort((a, b) => a.since.getTime() - b.since.getTime());
}

export type WaitingRow = { key: WaitingStep; name: string; href: string; count: number; late: number; oldestDays: number | null; bands: { key: AgeBand; name: string; count: number }[] };
export type Waiting = { rows: WaitingRow[]; count: number; late: number; value: number; /** Orders whose value is not in `value`. */ unvalued: number; oldestDays: number | null };

const money2 = (n: number) => Math.round(n * 100) / 100;

export function waitingByStep(orders: readonly AgedOrder[]): Waiting {
  const oldest = (list: readonly AgedOrder[]) => (list.length === 0 ? null : Math.max(...list.map((o) => o.days)));
  return {
    rows: WAITING_STEPS.map((s) => {
      const own = orders.filter((o) => o.step === s.key);
      return { key: s.key, name: s.name, href: s.href, count: own.length, late: own.filter((o) => o.late).length, oldestDays: oldest(own), bands: AGE_BANDS.map((b) => ({ key: b.key, name: b.name, count: own.filter((o) => o.band === b.key).length })) };
    }),
    count: orders.length,
    late: orders.filter((o) => o.late).length,
    value: money2(orders.reduce((sum, o) => sum + (o.value ?? 0), 0)),
    unvalued: orders.filter((o) => o.value === null).length,
    oldestDays: oldest(orders),
  };
}

export type Span = { from: string; to: string; label: string };

/**
 * The period to compare with, like for like and by whole days: the same weekday a week earlier, last week up to the same
 * weekday, last month up to the same date. `running` says the last day is today, so the current figures can still grow.
 */
export function comparisonSpan(view: DirectorView, from: string, to: string, now: Date): Span & { running: boolean } {
  const running = to === localDate(now);
  if (view === "month") {
    const start = addMonths(monthStartOf(from), -1);
    const last = addDays(monthStartOf(from), -1);
    const whole = to === addDays(addMonths(monthStartOf(from), 1), -1);
    const same = addDays(start, (Date.parse(to) - Date.parse(from)) / 86_400_000);
    const end = whole || same > last ? last : same;
    return { from: start, to: end, label: `${dayLabel(start).slice(4, -5)} to ${dayLabel(end).slice(4, -5)}`, running };
  }
  const a = addDays(from, -7);
  const b = addDays(to, -7);
  return { from: a, to: b, label: a === b ? dayLabel(a).slice(0, -5) : `${dayLabel(a).slice(0, -5)} to ${dayLabel(b).slice(0, -5)}`, running };
}

export type Change = { text: string; tone: "good" | "bad" | "plain" };

/** No percentage against nothing, and no verdict on a day that is not over: at ten in the morning every day looks bad. */
export function changeOf(now: number | null, before: number | null, o: { up: "good" | "plain"; points?: boolean; unfinished?: boolean }): Change {
  if (now === null || before === null) return { text: "nothing to compare", tone: "plain" };
  if (!o.points && before === 0) return { text: now === 0 ? "same as before" : "nothing before", tone: "plain" };
  if (o.unfinished) return { text: "day not over", tone: "plain" };
  // A percentage of a loss reads the wrong way round, so from below zero only the direction is given.
  if (!o.points && before < 0) return now === before ? { text: "same as before", tone: "plain" } : { text: now > before ? "better" : "worse", tone: o.up === "plain" ? "plain" : now > before ? "good" : "bad" };
  const diff = o.points ? Math.round((now - before) * 10) / 10 : percentChange(now, before)!;
  if (diff === 0) return { text: "same as before", tone: "plain" };
  return { text: `${diff > 0 ? "up" : "down"} ${Math.abs(diff)}${o.points ? " points" : "%"}`, tone: o.up === "plain" ? "plain" : diff > 0 ? "good" : "bad" };
}

export type Problem = { key: string; title: string; evidence: string; action: string; href: string; /** USD at stake; null when it cannot be put in money. */ amount: number | null };
export type ProblemFacts = {
  waiting: readonly AgedOrder[];
  /** Named in the evidence, e.g. "this week". */
  scope: string;
  /** Null when the reader may not see costs. */
  trips: { losing: { route: string; amount: number }[]; unknown: number; href: string } | null;
  lost: { amount: number; percent: number | null; products: { name: string; lost: number }[]; href: string };
  cash: { overdue: number; overdueUsd: number; oldestHours: number | null };
  claims: { count: number; valueUsd: number };
  returnsNotRecorded: number;
};

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const list = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
export const MAX_PROBLEMS = 5;
/** So that late orders, usually the most money, do not push every other kind of problem off the list. */
const MAX_LATE_STEPS = 2;

/** The most money first; a problem without a figure in money comes after those that have one. Nothing small is invented to fill the list. */
export function rankProblems(f: ProblemFacts): Problem[] {
  const late: Problem[] = WAITING_STEPS.flatMap((s) => {
    const own = f.waiting.filter((o) => o.step === s.key && o.late);
    if (own.length === 0) return [];
    const oldest = own[0]!;
    return [{
      key: `late:${s.key}`, title: `${n(own.length, "order")} ${s.problem}`,
      evidence: `Longer than ${n(s.lateAfterDays, "day")}. Oldest: ${oldest.customer}, ${n(oldest.days, "day")}.`,
      action: s.action, href: `/reports/director/waiting?step=${s.key}&late=1`, amount: money2(own.reduce((sum, o) => sum + (o.value ?? 0), 0)) || null,
    }];
  });
  const rest: Problem[] = [];
  if (f.lost.amount > 0) rest.push({ key: "lost", title: `${f.lost.percent === null ? "Some" : `${f.lost.percent}%`} of what customers ordered was not supplied`, evidence: `${f.scope[0]!.toUpperCase()}${f.scope.slice(1)}. Most on ${list(f.lost.products.slice(0, 3).map((p) => p.name))}.`, action: "Buy more of these, or tell customers early.", href: f.lost.href, amount: f.lost.amount });
  if (f.trips && f.trips.losing.length > 0) {
    const worst = [...f.trips.losing].sort((a, b) => a.amount - b.amount)[0]!;
    rest.push({ key: "trips", title: `${n(f.trips.losing.length, "trip")} lost money`, evidence: `After purchase and trip cost, ${f.scope}. Worst: ${worst.route}.`, action: "See which drops did not pay for the stop.", href: f.trips.href, amount: money2(Math.abs(f.trips.losing.reduce((sum, t) => sum + t.amount, 0))) });
  }
  if (f.cash.overdue > 0) rest.push({ key: "cash", title: `${n(f.cash.overdue, "trip")} back with cash not settled`, evidence: f.cash.oldestHours === null ? "Past the time allowed." : `Past the time allowed. Longest: ${n(Math.floor(f.cash.oldestHours / 24), "day")}.`, action: "Settle them with the drivers.", href: "/trips", amount: f.cash.overdueUsd || null });
  if (f.claims.count > 0) rest.push({ key: "claims", title: `${n(f.claims.count, "claim")} still open`, evidence: "In dispute at invoice prices. Not a credit note.", action: "Accept or reject each one.", href: "/invoice-claims?status=UNRESOLVED", amount: f.claims.valueUsd || null });
  if (f.trips && f.trips.unknown > 0) rest.push({ key: "unknown", title: `${n(f.trips.unknown, "trip")} with no result yet`, evidence: `A purchase cost, a price or the trip cost is missing, ${f.scope}.`, action: "Fill in what is missing on the trip.", href: "/trips", amount: null });
  if (f.returnsNotRecorded > 0) rest.push({ key: "returns", title: `${n(f.returnsNotRecorded, "returned line")} with no outcome`, evidence: "Resold, back in stock or thrown away? Until it is recorded the loss is unknown.", action: "Record it on the order.", href: "/lost-sales?tab=returns&show=unknown", amount: null });
  const byMoney = (a: Problem, b: Problem) => (b.amount ?? -1) - (a.amount ?? -1);
  return [...late.sort(byMoney).slice(0, MAX_LATE_STEPS), ...rest].sort(byMoney).slice(0, MAX_PROBLEMS);
}
