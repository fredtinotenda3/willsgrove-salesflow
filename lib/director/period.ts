/**
 * Milestone 17C -- the Director's time windows (pure).
 *
 * Days and weeks are business-local: Zimbabwe (Africa/Harare, UTC+2, no
 * daylight saving), so "today" starts at 00:00 in Harare, not UTC. Weeks run
 * Monday to Sunday. Every comparison is like for like:
 *   daily       today so far           vs yesterday to the same time
 *   week-start  last complete week     vs the week before it
 *   mid-week    this week to now       vs last week to the same point
 *   week-end    this week to now (the whole week once it is over)
 *                                      vs last week to the same point
 */

export const BUSINESS_UTC_OFFSET_MINUTES = 120;
export const BUSINESS_TIME_ZONE_LABEL = "Harare time (UTC+2)";

export type DirectorView = "daily" | "week-start" | "mid-week" | "week-end";
export const DIRECTOR_VIEWS: readonly DirectorView[] = ["daily", "week-start", "mid-week", "week-end"];

export type Window = { from: Date; to: Date; label: string };
export type DirectorPeriods = { view: DirectorView; current: Window; prior: Window; partial: boolean; weekStart: string; nextWeek: Window; anchorDate: string; daysElapsed: number };

const DAY = 86400000;
const OFFSET = BUSINESS_UTC_OFFSET_MINUTES * 60000;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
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

/** Monday of the business-local week containing `date`. */
export function mondayOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}

export function dayLabel(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${DAYS[(d.getUTCDay() + 6) % 7]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

function weekLabel(monday: string): string {
  return `week of ${dayLabel(monday)}`;
}

function timeLabel(instant: Date): string {
  return new Date(instant.getTime() + OFFSET).toISOString().slice(11, 16);
}

function isValidDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * Windows for a view. `anchor` (YYYY-MM-DD, business-local) lets the
 * Director look back at an earlier day or week; a future anchor is clamped
 * to today.
 */
export function directorPeriods(view: DirectorView, now: Date, anchor?: string | null): DirectorPeriods {
  const today = localDate(now);
  const day = isValidDate(anchor) && anchor <= today ? anchor : today;
  const monday = mondayOf(day);

  if (view === "daily") {
    const from = startOfLocalDay(day);
    const end = new Date(from.getTime() + DAY);
    const to = end.getTime() < now.getTime() ? end : now;
    const partial = to.getTime() < end.getTime();
    const elapsed = to.getTime() - from.getTime();
    const priorFrom = new Date(from.getTime() - DAY);
    return {
      view,
      current: { from, to, label: partial ? `${dayLabel(day)}, to ${timeLabel(to)}` : dayLabel(day) },
      prior: { from: priorFrom, to: new Date(priorFrom.getTime() + elapsed), label: partial ? `${dayLabel(addDays(day, -1))}, to ${timeLabel(to)}` : dayLabel(addDays(day, -1)) },
      partial,
      weekStart: monday,
      nextWeek: { from: startOfLocalDay(monday), to: startOfLocalDay(addDays(monday, 7)), label: weekLabel(monday) },
      anchorDate: day,
      daysElapsed: 1,
    };
  }

  if (view === "week-start") {
    const lastMonday = addDays(monday, -7);
    return {
      view,
      current: { from: startOfLocalDay(lastMonday), to: startOfLocalDay(monday), label: weekLabel(lastMonday) },
      prior: { from: startOfLocalDay(addDays(lastMonday, -7)), to: startOfLocalDay(lastMonday), label: weekLabel(addDays(lastMonday, -7)) },
      partial: false,
      weekStart: lastMonday,
      nextWeek: { from: startOfLocalDay(monday), to: startOfLocalDay(addDays(monday, 7)), label: weekLabel(monday) },
      anchorDate: day,
      daysElapsed: 7,
    };
  }

  // mid-week / week-end: this week to now vs last week to the same point.
  const from = startOfLocalDay(monday);
  const end = startOfLocalDay(addDays(monday, 7));
  const to = end.getTime() < now.getTime() ? end : now;
  const partial = to.getTime() < end.getTime();
  const elapsed = to.getTime() - from.getTime();
  const priorFrom = new Date(from.getTime() - 7 * DAY);
  return {
    view,
    current: { from, to, label: partial ? `${weekLabel(monday)}, to ${dayLabel(localDate(to))} ${timeLabel(to)}` : weekLabel(monday) },
    prior: { from: priorFrom, to: new Date(priorFrom.getTime() + elapsed), label: partial ? `${weekLabel(addDays(monday, -7))}, to the same point` : weekLabel(addDays(monday, -7)) },
    partial,
    weekStart: monday,
    nextWeek: { from: end, to: startOfLocalDay(addDays(monday, 14)), label: weekLabel(addDays(monday, 7)) },
    anchorDate: day,
    daysElapsed: Math.min(7, Math.max(0, elapsed / DAY)),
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
