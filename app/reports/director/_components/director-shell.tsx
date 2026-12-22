import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/system/page-header";
import Sidebar from "@/app/components/sidebar";
import { DAY_KEYS, addDays, addMonths, localDate, monthLabel, monthStartOf, mondayOf, type DirectorView } from "@/lib/director/period";

const SHORT: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

// A4 print: hide the app chrome and the pagers, keep sections whole, open every collapsed section.
const PRINT_CSS = `
@page { size: A4; margin: 12mm; }
@media print {
  aside, [data-print-hide] { display: none !important; }
  main { padding-left: 0 !important; }
  header.sticky { position: static !important; }
  section { break-inside: avoid; }
  [hidden] { display: block !important; }
  body { background: #fff !important; }
}`;

export function DirectorShell({ view, weekStart, anchor, showSunday, children }: { view: DirectorView; weekStart: string; anchor?: string; showSunday: boolean; children: ReactNode }) {
  const today = localDate(new Date());
  const thisWeek = mondayOf(today);
  // Sunday gets a tab once it has been reached (the business trades Monday to Saturday; Sunday activity still counts).
  const tabs = [...DAY_KEYS.filter((k) => k !== "sun" || showSunday || view === "sun" || addDays(weekStart, 6) <= today), "week" as const, "month" as const];
  const href = (v: DirectorView, w = weekStart) => `/reports/director/${v}?week=${w}`;
  // Milestone 43: the month view pages by month and exports the month.
  const monthStart = view === "month" ? monthStartOf(anchor ?? weekStart) : monthStartOf(weekStart);
  const thisMonth = monthStartOf(today);
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <style>{PRINT_CSS}</style>
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        {/* Milestone 43: standard page header (scrolls away); the briefing's control bar is the sticky element. Export and
            Print live in that control bar, so nothing here competes with it. */}
        <header className="border-b border-[#E8EBE6] bg-white px-4 py-3 sm:px-8">
          <PageHeader
            title="Director's brief"
            purpose="What needs your decision, where we are failing customers, and what trips and customers earn, with the evidence behind every figure."
            crumbs={[{ label: "Reports", href: "/reports" }, { label: "Director" }]}
          />
        </header>
        <div className="space-y-5 p-4 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-3" data-print-hide>
            <nav className="flex flex-wrap gap-1 rounded-xl border border-[#E8EBE6] bg-white p-1" aria-label="Director days">
              {tabs.map((t) => {
                const date = t === "week" || t === "month" ? null : addDays(weekStart, DAY_KEYS.indexOf(t));
                const future = date !== null && date > today;
                const active = view === t;
                const label = t === "week" ? "Weekly summary" : t === "month" ? `Month · ${monthLabel(view === "month" ? monthStart : monthStartOf(weekStart > thisMonth ? today : weekStart))}` : `${SHORT[t]} ${date!.slice(8)}${date === today ? " · today" : ""}`;
                return future ? (
                  <span key={t} className="cursor-not-allowed rounded-lg px-3 py-1.5 text-sm font-semibold text-gray-300" title="This day has not started yet">{label}</span>
                ) : (
                  <Link key={t} href={t === "month" ? href("month", view === "month" ? monthStart : weekStart) : href(t)} aria-current={active ? "page" : undefined} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${active ? "bg-[#17251E] text-white" : "text-[#5E6B63] hover:bg-gray-100"}`}>{label}</Link>
                );
              })}
            </nav>
            <div className="flex items-center gap-2 text-xs">
              {view === "month" ? (
                <>
                  <Link href={href("month", addMonths(monthStart, -1))} className="inline-flex h-9 items-center gap-1 rounded-md border border-gray-200 bg-white px-2 font-semibold text-[#17251E] hover:bg-gray-50"><ChevronLeft size={14} aria-hidden />Previous month</Link>
                  {monthStart < thisMonth ? <Link href={href("month", addMonths(monthStart, 1))} className="inline-flex h-9 items-center gap-1 rounded-md border border-gray-200 bg-white px-2 font-semibold text-[#17251E] hover:bg-gray-50">Next month<ChevronRight size={14} aria-hidden /></Link> : null}
                </>
              ) : (
                <>
                  <Link href={href(view === "week" ? "week" : view, addDays(weekStart, -7))} className="inline-flex h-9 items-center gap-1 rounded-md border border-gray-200 bg-white px-2 font-semibold text-[#17251E] hover:bg-gray-50"><ChevronLeft size={14} aria-hidden />Previous week</Link>
                  {weekStart < thisWeek ? <Link href={href(view === "week" ? "week" : view, addDays(weekStart, 7))} className="inline-flex h-9 items-center gap-1 rounded-md border border-gray-200 bg-white px-2 font-semibold text-[#17251E] hover:bg-gray-50">Next week<ChevronRight size={14} aria-hidden /></Link> : null}
                </>
              )}
              <form action={`/reports/director/${view}`} className="flex items-center gap-2">
                <label htmlFor="director-week" className="text-gray-600">{view === "month" ? "Month of" : "Week of"}</label>
                <input id="director-week" type="date" name="week" defaultValue={view === "month" ? monthStart : weekStart} max={today} className="h-9 rounded-md border border-gray-200 px-2" />
                <button type="submit" className="h-9 rounded-md bg-[#17251E] px-3 font-semibold text-white">Show</button>
              </form>
            </div>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
