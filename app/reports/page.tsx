import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";

/** M97: every report is on the menu, so there is no list of reports any more. Old links open the first one a person may see. */
export const instant = false;
export default async function ReportsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  redirect(user.role === "SALES_MANAGER" || user.role === "ADMINISTRATOR" ? "/reports/director" : "/insights");
}
