import { isValidDateOnlyString } from "@/lib/dates";
import { isValidId } from "@/lib/http";
import type { InsightFilters } from "./queries";

const STAGES = ["all", "NO_TRIP", "ON_TRIP", "settled", "TRIP_SETTLED", "NO_TRIP_DELIVERED"] as const;
const day = (ms: number) => new Date(ms + 2 * 3_600_000).toISOString().slice(0, 10); // Harare is UTC+2

/** Defaults: the last 30 days by invoice date, USD, every customer and stage. */
export function parseInsightFilters(get: (key: string) => string | null | undefined, now: Date = new Date()): InsightFilters {
  const from = get("from") ?? "";
  const to = get("to") ?? "";
  const customer = get("customer") ?? "";
  const stage = STAGES.find((s) => s === get("stage")) ?? "all";
  return {
    from: isValidDateOnlyString(from) ? from : day(now.getTime() - 29 * 86_400_000),
    to: isValidDateOnlyString(to) ? to : day(now.getTime()),
    currency: get("currency") === "ZWG" ? "ZWG" : "USD",
    customerId: isValidId(customer) ? customer : null,
    stage,
  };
}
