import { DAY_KEYS, addDays, addMonths, dayKeyOf, dayLabel, localDate, monthLabel, monthStartOf, mondayOf, type DirectorView } from "@/lib/director/period";

/**
 * Milestone 74 -- the Director's brief is graphs. This file is the pure part: which dates each graph covers, the links
 * to move between periods, and the customers' ranking. Nothing here reads the database.
 */
export type GraphPeriod = {
  /** The period asked for, inclusive Harare dates; it never runs past today. */
  dateFrom: string;
  dateTo: string;
  label: string;
  /** Ordered against invoiced needs more than one point: a day is drawn as the last point of its seven days. */
  trendFrom: string;
  trendLabel: string;
  previousHref: string;
  /** Null when the next period has not started. */
  nextHref: string | null;
};

const link = (view: DirectorView, date: string) => `/reports/director/${view}?week=${date}`;

export function graphPeriod(view: DirectorView, anchor: string, now: Date): GraphPeriod {
  const today = localDate(now);
  const capped = (d: string) => (d > today ? today : d);
  if (view === "month") {
    const from = monthStartOf(anchor);
    const next = addMonths(from, 1);
    return { dateFrom: from, dateTo: capped(addDays(next, -1)), label: monthLabel(from), trendFrom: from, trendLabel: "each day of the month", previousHref: link("month", addMonths(from, -1)), nextHref: next <= today ? link("month", next) : null };
  }
  const monday = mondayOf(anchor);
  if (view === "week") {
    const next = addDays(monday, 7);
    return { dateFrom: monday, dateTo: capped(addDays(monday, 6)), label: `Week of ${dayLabel(monday)}`, trendFrom: monday, trendLabel: "each day of the week", previousHref: link("week", addDays(monday, -7)), nextHref: next <= today ? link("week", next) : null };
  }
  const day = capped(addDays(monday, DAY_KEYS.indexOf(view)));
  const step = (d: string) => link(dayKeyOf(d), mondayOf(d));
  return { dateFrom: day, dateTo: day, label: day === today ? `Today, ${dayLabel(day)}` : dayLabel(day), trendFrom: addDays(day, -6), trendLabel: "the seven days to this day", previousHref: step(addDays(day, -1)), nextHref: day < today ? step(addDays(day, 1)) : null };
}

export type CustomerValue = { id: string; name: string; orders: number; value: number; /** Lines without a price: not in the value. */ unpriced: number };
export type CustomerOrder = { customerId: string; name: string; lines: { quantity: number; price: number | null }[] };

/** Customers by what they ordered, before VAT, in one currency. A line without a price is counted apart, never as zero. */
export function rankCustomers(orders: readonly CustomerOrder[], limit = 8): CustomerValue[] {
  const by = new Map<string, CustomerValue>();
  for (const o of orders) {
    const c = by.get(o.customerId) ?? { id: o.customerId, name: o.name, orders: 0, value: 0, unpriced: 0 };
    c.orders++;
    for (const l of o.lines) {
      if (l.price === null) c.unpriced++;
      else c.value += l.quantity * l.price;
    }
    by.set(o.customerId, c);
  }
  return [...by.values()].map((c) => ({ ...c, value: Math.round(c.value * 100) / 100 })).filter((c) => c.value > 0).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name)).slice(0, limit);
}

export type TripResult = { id: string; reference: string; route: string; amount: number | null; note: string };

/** Trips with a known result, lowest first, so a losing trip is the first thing seen; the unknown ones are counted apart. */
export function splitTrips(trips: readonly TripResult[], limit = 10): { known: (TripResult & { amount: number })[]; hidden: number; unknown: number } {
  const known = trips.filter((t): t is TripResult & { amount: number } => t.amount !== null).sort((a, b) => a.amount - b.amount);
  return { known: known.slice(0, limit), hidden: Math.max(0, known.length - limit), unknown: trips.length - known.length };
}
