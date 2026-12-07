import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { defaultView, mondayOf, localDate } from "@/lib/director/period";

/** Milestone 18 -- opens today's tab (Sunday opens the weekly summary). */
export const instant = false;

export default async function DirectorIndex() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const now = new Date();
  redirect(`/reports/director/${defaultView(now)}?week=${mondayOf(localDate(now))}`);
}
