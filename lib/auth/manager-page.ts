import "server-only";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";

/** For pages only managers and administrators may open: others go to `elsewhere`, signed-out visitors to the login page. */
export async function requireManagerPage(elsewhere: string): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect(elsewhere);
}
