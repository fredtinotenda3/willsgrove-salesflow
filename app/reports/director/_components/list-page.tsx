import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import Sidebar from "@/app/components/sidebar";

/** Milestone 92 -- the page behind a bar of the Director's charts: a title, filters and one table of orders. */
export function ListPage({ title, sub, filters, head, right, children, empty }: { title: string; sub: string; filters?: ReactNode; head: string[]; /** Columns aligned right, by index. */ right: number[]; children: ReactNode[]; empty: string }) {
  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="border-b border-[#E8EBE6] bg-white py-3 pl-20 pr-4 md:px-6">
          <Link href="/reports/director" className="inline-flex items-center gap-1 text-xs font-semibold text-[#28583F] hover:underline"><ArrowLeft size={13} aria-hidden /> Director&apos;s page</Link>
          <h1 className="mt-0.5 text-lg font-bold text-[#17251E]">{title}</h1>
          <p className="text-xs text-[#5E6B63]">{sub}</p>
        </header>
        <div className="space-y-3 p-4 lg:p-6">
          {filters}
          {children.length === 0 ? <p className="rounded-xl border border-[#E8EBE6] bg-white py-12 text-center text-sm text-[#5E6B63]">{empty}</p> : (
            <div className="overflow-x-auto rounded-xl border border-[#E8EBE6] bg-white">
              <table className="w-full text-left text-xs text-[#17251E]">
                <thead><tr>{head.map((h, i) => <th key={h} scope="col" className={`px-3 py-2 ${right.includes(i) ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
                <tbody>{children}</tbody>
              </table>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
export const cell = "border-t border-[#EEF1EE] px-3 py-1.5";
export const number = `${cell} text-right tabular-nums whitespace-nowrap`;
