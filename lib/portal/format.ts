/** Milestone 54 -- dates and money as the portal shows them. Dates are in Harare time; money keeps the order's currency beside it. */
const DATE = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", year: "numeric" });
const DATE_TIME = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function portalDate(v: string | Date | null | undefined): string {
  if (!v) return "—";
  const d = typeof v === "string" ? new Date(v.length === 10 ? `${v}T12:00:00Z` : v) : v;
  return Number.isNaN(d.getTime()) ? "—" : DATE.format(d);
}

export function portalDateTime(v: string | Date | null | undefined): string {
  if (!v) return "—";
  const d = typeof v === "string" ? new Date(v) : v;
  return Number.isNaN(d.getTime()) ? "—" : DATE_TIME.format(d);
}

/** Never adds currencies: one amount, one currency code. A missing amount is shown as missing, not as zero. */
export function portalMoney(amount: string | null | undefined, currency: string | null | undefined, decimals = 2): string {
  if (amount === null || amount === undefined || amount === "") return "—";
  const n = Number(amount);
  if (!Number.isFinite(n)) return "—";
  const text = n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: decimals });
  return currency ? `${currency} ${text}` : text;
}

export function portalQuantity(q: string): string {
  const n = Number(q);
  return Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 4 }) : q;
}
