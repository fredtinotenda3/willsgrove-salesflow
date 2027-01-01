import { redirect } from "next/navigation";
import { lostSalesLink } from "@/lib/lost-sales/old-link";

/** M95: returned goods are a tab of the Lost sales report. */
export const instant = false;
export default async function ReturnedGoodsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(lostSalesLink("returns", await searchParams));
}
