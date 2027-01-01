import { redirect } from "next/navigation";
import { lostSalesLink } from "@/lib/lost-sales/old-link";

/** M95: the analytics are the Lost sales report itself. */
export const instant = false;
export default async function LostSalesAnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(lostSalesLink("overview", await searchParams));
}
