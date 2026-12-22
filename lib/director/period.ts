/**
 * Milestone 17C / 18 -- the Director's time windows (pure).
 *
 * Days are business-local: Zimbabwe (Africa/Harare, UTC+2, no daylight
 * saving), so a day starts at 00:00 in Harare, not UTC. Weeks run Monday to
 * Sunday. Each tab is ONE window and shows only what happened inside it:
 *
 *   mon .. sun   that business day (today: to now)
 *   week         the whole week (this week: to now)
 *   month        the calendar month (this month: to now) -- Milestone 43
 *
 * The comparison is like for like: a day against the SAME weekday of the
 * previous week (Monday is not compared with Saturday -- produce ordering
 * has a strong weekday pattern), a week against the previous week to the
 * same point, a month against the previous calendar month to the same point
 * (the same elapsed time from the 1st, capped at that month's end).
 */

export const BUSINESS_UTC_OFFSET_MINUTES = 120;
export const BUSINESS_TIME_ZONE_LABEL = "Harare time (UTC+2)";

export const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type DayKey = (typeof DAY_KEYS)[number];
export type DirectorView = DayKey | "week" | "month";
export const DIRECTOR_VIEWS: readonly DirectorView[] = [...DAY_KEYS, "week", "month"];
export const DAY_NAMES: Record<DayKey, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

export type Window = { from: Date; to: Date; label: string };
export type DirectorWindow = {
  view: DirectorView;
  weekStart: string;
  /** Business-local date of the day (day views), the Monday (week view) or the 1st (month view). */
  date: string;
  current: Window;
  comparison: Window;
  /** The window has not started yet (a later day of the current week). */
  future: boolean;
  /** The window is still running (today / this week). */
  partial: boolean;
};

const DAY = 86400000;
const OFFSET = BUSINESS_UTC_OFFSET_MINUTES * 60000;
const SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function isDirectorView(v: string | undefined | null): v is DirectorView {
  return !!v && (DIRECTOR_VIEWS as readonly string[]).includes(v);
}

/** Business-local calendar date (YYYY-MM-DD) of an instant. */
export function localDate(instant: Date): string {
  return new Date(instant.getTime() + OFFSET).toISOString().slice(0, 10);
}

/** The UTC instant at which a business-local date starts. */
export function startOfLocalDay(date: string): Date {
  return new Date(Date.parse(`${date}T00:00:00Z`) - OFFSET);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** Monday of the week containing `date`. */
export function mondayOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}

export function dayKeyOf(date: string): DayKey {
  return DAY_KEYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];
}

export function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${SHORT[(d.getUTCDay() + 6) % 7]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function isValidDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function timeLabel(instant: Date): string {
  return new Date(instant.getTime() + OFFSET).toISOString().slice(11, 16);
}

/** The Monday a request refers to: any valid date in the week, clamped to the current week. */
export function resolveWeekStart(raw: string | null | undefined, now: Date): string {
  const thisWeek = mondayOf(localDate(now));
  if (!isValidDate(raw)) return thisWeek;
  const m = mondayOf(raw);
  return m > thisWeek ? thisWeek : m;
}

/** First day (YYYY-MM-01) of the month containing `date`. */
export function monthStartOf(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** First day of the month `months` after (or before, if negative) the month starting `monthStart`. */
export function addMonths(monthStart: string, months: number): string {
  const y = Number(monthStart.slice(0, 4));
  const m = Number(monthStart.slice(5, 7)) - 1 + months;
  const d = new Date(Date.UTC(y, m, 1));
  return d.toISOString().slice(0, 10);
}

export function monthLabel(monthStart: string): string {
  return `${MONTH_NAMES[Number(monthStart.slice(5, 7)) - 1]} ${monthStart.slice(0, 4)}`;
}

/** The month a request refers to: any valid date in it, clamped to the current month. */
export function resolveMonthStart(raw: string | null | undefined, now: Date): string {
  const thisMonth = monthStartOf(localDate(now));
  if (!isValidDate(raw)) return thisMonth;
  const m = monthStartOf(raw);
  return m > thisMonth ? thisMonth : m;
}

/**
 * The period a Director URL refers to. Day and week views take the Monday of the requested week; the month view takes
 * the 1st of the requested month, and its `weekStart` (for the day tabs) is the week holding the month's last day
 * reached so far.
 */
export function resolveDirectorPeriod(view: DirectorView, raw: string | null | undefined, now: Date): { anchor: string; weekStart: string } {
  if (view !== "month") {
    const weekStart = resolveWeekStart(raw, now);
    return { anchor: weekStart, weekStart };
  }
  const monthStart = resolveMonthStart(raw, now);
  const today = localDate(now);
  const lastDay = addDays(addMonths(monthStart, 1), -1);
  return { anchor: monthStart, weekStart: mondayOf(lastDay < today ? lastDay : today) };
}

/** The tab to open by default: today's day (Sunday opens the week summary). */
export function defaultView(now: Date): DirectorView {
  const key = dayKeyOf(localDate(now));
  return key === "sun" ? "week" : key;
}

export function directorWindow(view: DirectorView, weekStart: string, now: Date): DirectorWindow {
  if (view === "month") {
    // For the month view the second argument is the 1st of the month (see resolveDirectorPeriod).
    const monthStart = monthStartOf(weekStart);
    const prevStart = addMonths(monthStart, -1);
    const from = startOfLocalDay(monthStart);
    const end = startOfLocalDay(addMonths(monthStart, 1));
    const future = from.getTime() > now.getTime();
    const partial = !future && end.getTime() > now.getTime();
    const to = partial ? now : end;
    const span = to.getTime() - from.getTime();
    const prevFrom = startOfLocalDay(prevStart);
    const prevTo = partial ? new Date(Math.min(prevFrom.getTime() + Math.max(0, span), from.getTime())) : from;
    return {
      view,
      weekStart: monthStart,
      date: monthStart,
      current: { from, to, label: `${monthLabel(monthStart)}${partial ? `, to ${dayLabel(localDate(now))} ${timeLabel(now)}` : ""}` },
      comparison: { from: prevFrom, to: prevTo, label: `${monthLabel(prevStart)}${partial ? ", to the same point" : ""}` },
      future,
      partial,
    };
  }
  if (view === "week") {
    const from = startOfLocalDay(weekStart);
    const end = startOfLocalDay(addDays(weekStart, 7));
    const future = from.getTime() > now.getTime();
    const partial = !future && end.getTime() > now.getTime();
    const to = partial ? now : end;
    const span = to.getTime() - from.getTime();
    const prevFrom = new Date(from.getTime() - 7 * DAY);
    return {
      view,
      weekStart,
      date: weekStart,
      current: { from, to, label: `Week of ${dayLabel(weekStart)}${partial ? `, to ${dayLabel(localDate(now))} ${timeLabel(now)}` : ""}` },
      comparison: { from: prevFrom, to: new Date(prevFrom.getTime() + Math.max(0, span)), label: `week of ${dayLabel(addDays(weekStart, -7))}${partial ? ", to the same point" : ""}` },
      future,
      partial,
    };
  }
  const date = addDays(weekStart, DAY_KEYS.indexOf(view));
  const from = startOfLocalDay(date);
  const end = startOfLocalDay(addDays(date, 1));
  const future = from.getTime() > now.getTime();
  const partial = !future && end.getTime() > now.getTime();
  const to = partial ? now : end;
  const span = to.getTime() - from.getTime();
  const prevFrom = new Date(from.getTime() - 7 * DAY);
  return {
    view,
    weekStart,
    date,
    current: { from, to, label: `${DAY_NAMES[view]} ${dayLabel(date).slice(4)}${partial ? `, to ${timeLabel(now)}` : ""}` },
    comparison: { from: prevFrom, to: new Date(prevFrom.getTime() + Math.max(0, span)), label: `${DAY_NAMES[view]} ${dayLabel(addDays(date, -7)).slice(4)}${partial ? `, to ${timeLabel(now)}` : ""}` },
    future,
    partial,
  };
}

/**
 * Pace to a weekly target. Straight-line pace (target x days elapsed / 7) is
 * shown as what it is -- a straight line, not a forecast. Target 0 = none set.
 */
export function paceToTarget(actual: number, target: number, daysElapsed: number): { status: "no-target" } | { status: "ok"; percentOfTarget: number; straightLineByNow: number; aheadBy: number } {
  if (!target || target <= 0) return { status: "no-target" };
  const byNow = (target * Math.min(7, Math.max(0, daysElapsed))) / 7;
  return { status: "ok", percentOfTarget: Math.round((actual / target) * 1000) / 10, straightLineByNow: Math.round(byNow * 100) / 100, aheadBy: Math.round((actual - byNow) * 100) / 100 };
}

export function percentChange(current: number, previous: number): number | null {
  if (previous === 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** How a period is named in sentences: "today", "on Tuesday", "this week", "in November 2026". */
export function scopeOf(view: DirectorView, partial: boolean, anchor = ""): string {
  if (view === "week") return partial ? "this week" : "that week";
  if (view === "month") return partial ? "this month" : `in ${monthLabel(anchor)}`;
  return partial ? "today" : `on ${DAY_NAMES[view]}`;
}
