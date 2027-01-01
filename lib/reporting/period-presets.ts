import { addDays, addMonths, localDate, monthStartOf } from "@/lib/director/period";
import { weekStart } from "@/lib/profitability/economics";

/** The periods people ask for, so that nobody has to type dates. */
export function periodPresets(now: Date): { label: string; from: string; to: string }[] {
  const today = localDate(now);
  const month = monthStartOf(today);
  return [
    { label: "This week", from: weekStart(today), to: today },
    { label: "4 weeks", from: addDays(today, -27), to: today },
    { label: "This month", from: month, to: today },
    { label: "Last month", from: addMonths(month, -1), to: addDays(month, -1) },
  ];
}
