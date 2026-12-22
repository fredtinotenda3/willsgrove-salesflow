import { DAY_KEYS, addDays, addMonths, localDate, monthStartOf, type DirectorView } from "@/lib/director/period";

/**
 * Milestone 43: the Day / Week / Month switch, as links that keep the period being looked at. `date` is the report's
 * own date (the day, the Monday, or the 1st of the month). Pure.
 */
export function periodTabs(view: DirectorView, date: string, now: Date): { key: "day" | "week" | "month"; label: string; href: string; active: boolean }[] {
  const today = localDate(now);
  const isDay = view !== "week" && view !== "month";
  // From a month, Day and Week open its last day reached (today for the current month).
  const monthEnd = addDays(addMonths(monthStartOf(date), 1), -1);
  const focus = isDay ? date : view === "month" ? (monthEnd < today ? monthEnd : today) : date;
  const dayKey = DAY_KEYS[(new Date(`${focus}T00:00:00Z`).getUTCDay() + 6) % 7];
  const week = view === "week" ? date : addDays(focus, -((new Date(`${focus}T00:00:00Z`).getUTCDay() + 6) % 7));
  const dayHref = view === "week" ? `/reports/director/${DAY_KEYS[(new Date(`${(today < addDays(date, 6) ? today : addDays(date, 6))}T00:00:00Z`).getUTCDay() + 6) % 7]}?week=${date}` : `/reports/director/${dayKey}?week=${week}`;
  return [
    { key: "day", label: "Day", href: dayHref, active: isDay },
    { key: "week", label: "Week", href: `/reports/director/week?week=${week}`, active: view === "week" },
    { key: "month", label: "Month", href: `/reports/director/month?week=${view === "month" ? date : focus}`, active: view === "month" },
  ];
}

