/**
 * Milestone 18 -- orders list grouping (pure). Orders are listed last in,
 * first shown (newest received first) and grouped by the business-local
 * (Harare, UTC+2) day they were received, so the order taken at 00:30 on
 * Tuesday sits under Tuesday, not Monday.
 */

const OFFSET_MS = 120 * 60000;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function receivedDayKey(iso: string): string {
  return new Date(new Date(iso).getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

export function receivedGroupLabel(iso: string, now: Date = new Date()): string {
  const key = receivedDayKey(iso);
  const today = receivedDayKey(now.toISOString());
  const diff = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${key}T00:00:00Z`)) / 86400000);
  const d = new Date(`${key}T00:00:00Z`);
  const full = `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  if (diff === 0) return `Today · ${full}`;
  if (diff === 1) return `Yesterday · ${full}`;
  return full;
}

/** Local time of day (HH:MM, Harare) the order was received. */
export function receivedTime(iso: string): string {
  return new Date(new Date(iso).getTime() + OFFSET_MS).toISOString().slice(11, 16);
}

/** Row number across pages: page 2 with 10 per page starts at 11. */
export function rowNumber(page: number, pageSize: number, index: number): number {
  return (Math.max(1, page) - 1) * pageSize + index + 1;
}

/** Compact "when received" for a table cell: "Today 14:05", "Yesterday 09:12", "Mon 30 Nov 08:40". */
export function receivedShort(iso: string, now: Date = new Date()): string {
  const key = receivedDayKey(iso);
  const today = receivedDayKey(now.toISOString());
  const diff = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${key}T00:00:00Z`)) / 86400000);
  const d = new Date(`${key}T00:00:00Z`);
  const day = diff === 0 ? "Today" : diff === 1 ? "Yesterday" : `${DAYS[d.getUTCDay()].slice(0, 3)} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return `${day} ${receivedTime(iso)}`;
}
