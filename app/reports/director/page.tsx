import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { mondayOf, localDate } from "@/lib/director/period";

/** Milestone 18 -- opens this week (M74: a day on its own is too little to draw). */
export const instant = false;

export default async function DirectorIndex() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  redirect(`/reports/director/week?week=${mondayOf(localDate(new Date()))}`);
}
