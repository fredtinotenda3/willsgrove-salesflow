import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { localDate } from "@/lib/director/period";

/**
 * Milestone 17C -- opens the view that fits the day: Monday -> week start,
 * Wednesday -> mid-week, Friday -> week end, any other day -> daily.
 * The Director can switch views from the tabs.
 */
export const instant = false;

export default async function DirectorIndex() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const dow = new Date(`${localDate(new Date())}T00:00:00Z`).getUTCDay();
  redirect(`/reports/director/${dow === 1 ? "week-start" : dow === 3 ? "mid-week" : dow === 5 ? "week-end" : "daily"}`);
}
