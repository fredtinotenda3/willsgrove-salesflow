import Link from "next/link";
import type { ReactNode } from "react";
import { Download } from "lucide-react";
import Sidebar from "@/app/components/sidebar";
import { PrintButton } from "@/app/reports/management/pack/print-button";
import type { DirectorView } from "@/lib/director/period";

export const VIEW_TABS: { view: DirectorView; label: string }[] = [
  { view: "daily", label: "Daily" },
  { view: "week-start", label: "Monday" },
  { view: "mid-week", label: "Wednesday" },
  { view: "week-end", label: "Friday" },
];

// A4 print: hide the app chrome and the pagers, keep sections whole.
const PRINT_CSS = `
@page { size: A4; margin: 12mm; }
@media print {
  aside, [data-print-hide] { display: none !important; }
  main { padding-left: 0 !important; }
  header.sticky { position: static !important; }
  section { break-inside: avoid; }
  body { background: #fff !important; }
}`;

export function DirectorShell({ view, anchor, children }: { view: DirectorView; anchor: string; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <style>{PRINT_CSS}</style>
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="sticky top-0 z-30 flex h-19 items-center justify-between border-b border-[#E8EBE6] bg-white px-8">
          <div>
            <p className="text-xs text-gray-400">Workspace / Reports / Director</p>
            <h1 className="mt-1 text-lg font-bold text-[#17251E]">Director&apos;s Command Centre</h1>
          </div>
          <div className="flex items-center gap-2" data-print-hide>
            <a href={`/api/reports/director/${view}/export?date=${anchor}`} className="inline-flex items-center gap-2 rounded-xl border border-[#E7ECE7] bg-white px-4 py-2 text-sm font-semibold text-[#17251E] hover:bg-gray-50">
              <Download size={15} aria-hidden /> Excel
            </a>
            <PrintButton />
          </div>
        </header>
        <div className="space-y-5 p-8">
          <div className="flex flex-wrap items-center justify-between gap-3" data-print-hide>
            <nav className="flex gap-1 rounded-xl border border-[#E8EBE6] bg-white p-1" aria-label="Director views">
              {VIEW_TABS.map((t) => (
                <Link key={t.view} href={`/reports/director/${t.view}`} aria-current={view === t.view ? "page" : undefined} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${view === t.view ? "bg-[#17251E] text-white" : "text-[#718078] hover:bg-gray-100"}`}>
                  {t.label}
                </Link>
              ))}
            </nav>
            <form action={`/reports/director/${view}`} className="flex items-center gap-2 text-xs">
              <label htmlFor="director-date" className="text-gray-500">{view === "daily" ? "Day" : "Any day in the week"}</label>
              <input id="director-date" type="date" name="date" defaultValue={anchor} className="h-9 rounded-md border border-gray-200 px-2" />
              <button type="submit" className="h-9 rounded-md bg-[#17251E] px-3 font-semibold text-white">Show</button>
            </form>
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}
