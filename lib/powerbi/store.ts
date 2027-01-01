import "server-only";
import type { TripContribution } from "@/lib/contribution/core";
import { loadContribution } from "@/lib/contribution/queries";
import { prisma } from "@/lib/prisma";
import { STORE } from "./views";

/**
 * Milestone 98 -- the contribution for Power BI: the app's own result (loadContribution), stored as it is. Everything is
 * replaced in one transaction, so a reader sees the old result or the new one and never half of each.
 */
export type StoredContribution = { trips: number; lines: number; at: Date };

const TRIPS_AT_ONCE = 500;
const ROWS_AT_ONCE = 2000;
const chunks = <T,>(rows: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size));

const resultOf = (t: Pick<TripContribution, "status" | "tripCost">) => (t.status === "COMPLETE" ? "Complete" : t.status === "PARTIAL" ? "Some costs or prices are missing" : t.tripCost === null ? "No trip cost recorded" : "No line with both a cost and a price");
const LINE_COLUMNS = "trip_id text, trip_day date, trip_complete boolean, order_id text, customer_id text, product_id text, product text, unit text, quantity numeric, sales numeric, purchase_cost numeric, thrown_away numeric, trip_cost_share numeric, contribution numeric";
const TRIP_COLUMNS = "trip_id text, trip_day date, result text, final boolean, sales numeric, purchase_cost numeric, thrown_away numeric, trip_cost numeric, contribution numeric";
const names = (columns: string) => columns.split(", ").map((c) => c.split(" ")[0]).join(", ");
const insert = (table: string, columns: string) => `INSERT INTO ${STORE}.${table} (${names(columns)}, calculated_at) SELECT ${names(columns)}, $2::timestamptz FROM jsonb_to_recordset($1::jsonb) AS r(${columns})`;

/** False until `npm run db:powerbi` has been run on this database. */
export async function powerBiReady(): Promise<boolean> {
  const [row] = await prisma.$queryRawUnsafe<{ ready: boolean }[]>(`SELECT to_regclass('${STORE}.contribution_lines') IS NOT NULL AND to_regclass('${STORE}.trip_results') IS NOT NULL AS ready`);
  return row?.ready === true;
}

/** Null when Power BI is not set up here. */
export async function storeContribution(at = new Date()): Promise<StoredContribution | null> {
  if (!(await powerBiReady())) return null;
  // The trips of the reports: left, not cancelled, no demonstration data.
  const left = await prisma.trip.findMany({ where: { isDemo: false, departedAt: { not: null }, status: { notIn: ["PLANNED", "CANCELLED"] } }, orderBy: [{ departedAt: "asc" }, { id: "asc" }], select: { id: true } });
  const trips: Record<string, unknown>[] = [];
  const lines: Record<string, unknown>[] = [];
  for (const some of chunks(left.map((t) => t.id), TRIPS_AT_ONCE)) {
    const result = await loadContribution(some);
    const day = new Map(result.trips.map((t) => [t.tripId, t.date]));
    const complete = new Set(result.trips.filter((t) => t.status === "COMPLETE").map((t) => t.tripId));
    for (const t of result.trips) {
      const done = t.status === "COMPLETE";
      // Only a complete trip has figures: a part of a result would read as the whole.
      trips.push({ trip_id: t.tripId, trip_day: t.date, result: resultOf(t), final: t.basis === "SETTLED", sales: done ? t.tsp : null, purchase_cost: done ? t.tppCosted : null, thrown_away: done ? t.writeOff : null, trip_cost: t.tripCost, contribution: done ? t.contribution : null });
    }
    for (const l of result.lines) lines.push({ trip_id: l.tripId, trip_day: day.get(l.tripId), trip_complete: complete.has(l.tripId), order_id: l.orderId, customer_id: l.customerId, product_id: l.productId, product: l.productName, unit: l.unit.trim().toUpperCase(), quantity: l.quantity, sales: l.sales, purchase_cost: l.purchase, thrown_away: l.writeOff, trip_cost_share: l.tripShare, contribution: l.contribution });
  }
  await prisma.$transaction([
    // Two refreshes at once would each add their rows: the second waits for the first.
    prisma.$executeRawUnsafe(`LOCK TABLE ${STORE}.trip_results, ${STORE}.contribution_lines IN SHARE ROW EXCLUSIVE MODE`),
    prisma.$executeRawUnsafe(`DELETE FROM ${STORE}.contribution_lines`),
    prisma.$executeRawUnsafe(`DELETE FROM ${STORE}.trip_results`),
    ...chunks(trips, ROWS_AT_ONCE).map((rows) => prisma.$executeRawUnsafe(insert("trip_results", TRIP_COLUMNS), JSON.stringify(rows), at)),
    ...chunks(lines, ROWS_AT_ONCE).map((rows) => prisma.$executeRawUnsafe(insert("contribution_lines", LINE_COLUMNS), JSON.stringify(rows), at)),
  ]);
  return { trips: trips.length, lines: lines.length, at };
}
