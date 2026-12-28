import Link from "next/link";
import { redirect } from "next/navigation";
import { Trail } from "@/components/system/trail";
import { getCurrentUser } from "@/lib/auth/current-user";
import { listAssignableUsers, listTrackedActions } from "@/lib/management-intelligence/actions";
import { dayLabel } from "@/lib/outlook/analysis";
import { getBusinessOutlook } from "@/lib/outlook/queries";
import Sidebar from "../../components/sidebar";
import { OutlookView } from "./view";

/** Milestone 71 -- Forecast and advice. Managers and administrators only: it shows costs and every customer's sales. */
export const instant = false;

export default async function OutlookPage({ searchParams }: { searchParams: Promise<{ currency?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const currency = (await searchParams).currency === "ZWG" ? "ZWG" : "USD";
  const loaded = await Promise.all([getBusinessOutlook(currency), listTrackedActions(), listAssignableUsers()]).catch((error) => {
    console.error("Forecast and advice failed:", error);
    return null;
  });
  return (
    <div className="min-h-screen bg-[#F4F6F4]">
      <Sidebar />
      <main className="min-h-screen md:pl-[260px]">
        <header className="flex flex-wrap items-end gap-3 border-b border-[#E3E8E3] bg-white px-4 py-3 pl-20 sm:px-6 md:pl-6">
          <div className="mr-auto">
            <Trail parts={["Results", "Forecast and advice"]} />
            <h2 className="mt-1 text-lg font-bold text-[#17251E]">Forecast and advice</h2>
            {loaded ? <p className="text-xs text-[#5E6B63]">From records since {dayLabel(loaded[0].from)}. Forecasts are estimates, not promises.</p> : null}
          </div>
          <nav aria-label="Currency" className="flex gap-2">
            {["USD", "ZWG"].map((c) => <Link key={c} href={`/reports/outlook?currency=${c}`} aria-current={c === currency ? "page" : undefined} className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${c === currency ? "border-[#173D2E] bg-[#173D2E] text-white" : "border-[#C9D5C3] bg-white text-[#173D2E]"}`}>{c}</Link>)}
          </nav>
        </header>
        {loaded ? <OutlookView data={loaded[0]} tracked={loaded[1]} assignees={loaded[2]} /> : <p role="alert" className="m-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">These figures could not be loaded. Try again.</p>}
      </main>
    </div>
  );
}
