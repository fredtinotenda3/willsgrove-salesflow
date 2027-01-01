import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, FileSpreadsheet } from "lucide-react";
import Sidebar from "@/app/components/sidebar";
import { dayLabel } from "@/lib/director/period";
import { periodPresets } from "@/lib/reporting/period-presets";
import { PrintButton } from "./print-button";

/** Milestone 94 -- the frame of every report: name, dates, tabs, print and Excel, always in the same place. */
const PRINT_CSS = `
@page { size: A4 landscape; margin: 10mm; }
@media print {
  aside, [data-print-hide] { display: none !important; }
  main { padding-left: 0 !important; }
  body { background: #fff !important; }
  tr, figure { break-inside: avoid; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;
export const reportField = "h-8 rounded-md border border-[#D5DDD6] bg-white px-2 text-xs text-[#17251E]";

export function ReportPage({ title, what, path, tabs, tab, from, to, now, sub, keep = {}, filters, exportHref, children }: {
  title: string; /** What the dates are of, e.g. "Trips that left". */ what: string; path: string; tabs: { id: string; label: string }[]; tab: string; /** Left out by a report that always looks at the same weeks. */ from?: string; to?: string; now: Date; /** Written under the title instead of the dates. */ sub?: string;
  /** Filters carried from tab to tab and to another period. */ keep?: Record<string, string>; /** More fields for the form with the dates. */ filters?: ReactNode; exportHref: string; children: ReactNode;
}) {
  const href = (extra: Record<string, string>) => `${path}?${new URLSearchParams({ tab, ...(from && to ? { from, to } : {}), ...keep, ...extra })}`;
  return (
    <div className="min-h-screen bg-[#F7F8F6] print:bg-white">
      <style>{PRINT_CSS}</style>
      <Sidebar />
      <main className="min-h-screen md:pl-65">
        <header className="border-b border-[#E8EBE6] bg-white">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
            <div className="mr-auto max-md:min-h-12 max-md:pl-14">
              <h1 className="text-lg font-bold text-[#17251E]">{title}</h1>
              <p className="text-xs text-[#5E6B63]">{from && to ? `${what} ${dayLabel(from)} to ${dayLabel(to)}` : what}{sub ? `. ${sub}` : ""}</p>
            </div>
            {from || filters ? <form action={path} className="flex flex-wrap items-center gap-1.5" data-print-hide>
              {from && to ? periodPresets(now).map((p) => { const on = p.from === from && p.to === to; return <Link key={p.label} href={href({ from: p.from, to: p.to })} aria-current={on ? "true" : undefined} className={`flex h-8 items-center rounded-md px-3 text-xs font-semibold ${on ? "bg-[#173D2E] text-white" : "bg-[#EEF2EE] text-[#3D4A42] hover:bg-[#E2E9E3]"}`}>{p.label}</Link>; }) : null}
              <input type="hidden" name="tab" value={tab} />
              {from && to ? <><input type="date" name="from" aria-label="From" defaultValue={from} className={reportField} /><input type="date" name="to" aria-label="To" defaultValue={to} className={reportField} /></> : null}
              {filters}
              <button type="submit" className="h-8 rounded-md bg-[#173D2E] px-3 text-xs font-semibold text-white hover:bg-[#28583F]">Show</button>
            </form> : null}
          </div>
          <div className="flex flex-wrap items-end justify-between gap-x-4 px-4 sm:px-6" data-print-hide>
            <nav aria-label={title} className="flex min-w-0 gap-1 overflow-x-auto">
              {tabs.map((t) => <Link key={t.id} href={href({ tab: t.id })} aria-current={tab === t.id ? "page" : undefined} className={`shrink-0 border-b-2 px-3 py-2 text-xs font-semibold ${tab === t.id ? "border-[#1F7A4D] text-[#17251E]" : "border-transparent text-[#5E6B63] hover:text-[#17251E]"}`}>{t.label}</Link>)}
            </nav>
            <div className="flex items-center gap-1.5 pb-1.5">
              <PrintButton />
              <a href={exportHref} className="inline-flex items-center gap-2 rounded-xl border border-[#E7ECE7] bg-white px-4 py-2 text-sm font-semibold text-[#17251E] hover:bg-gray-50"><FileSpreadsheet size={15} aria-hidden /> Excel</a>
            </div>
          </div>
        </header>
        <div className="space-y-4 p-4 sm:px-6 print:p-0">{children}</div>
      </main>
    </div>
  );
}

export function ReportCard({ title, sub, more, children }: { title: string; sub?: string; more?: { href: string; label: string }; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-[#E1E7E2] bg-white p-4 sm:p-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-bold text-[#17251E]">{title}{sub ? <span className="font-normal text-[#5E6B63]"> {sub}</span> : null}</h2>
        {more ? <Link href={more.href} className="text-xs font-semibold text-[#28583F] hover:underline" data-print-hide>{more.label}</Link> : null}
      </div>
      {children}
    </section>
  );
}

const TONE = { good: "text-[#1F7A4D]", bad: "text-red-800", plain: "text-[#5E6B63]" } as const;
export type ReportFigure = { label: string; value: string; change?: { text: string; tone: keyof typeof TONE } | null; detail: string; href: string };

/** Five headline figures, each opening what is behind it. */
export function ReportFigures({ items }: { items: ReportFigure[] }) {
  return (
    <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[#E1E7E2] bg-[#E8ECE8] lg:grid-cols-5 print:grid-cols-5">
      {items.map((f) => (
        <Link key={f.label} href={f.href} className="flex min-w-0 flex-col bg-white px-4 py-3 transition last:max-lg:col-span-2 hover:bg-[#F7FAF4] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1F5135] print:last:col-span-1">
          <span className="text-[11px] font-semibold text-[#5E6B63]">{f.label}</span>
          <span className={`mt-0.5 text-xl font-bold tabular-nums ${f.value.startsWith("-") ? "text-red-800" : "text-[#17251E]"}`}>{f.value}</span>
          {f.change ? <span className={`text-[11px] font-semibold ${TONE[f.change.tone]}`}>{f.change.text}</span> : null}
          <span className="mt-0.5 text-[11px] text-[#5E6B63]">{f.detail}</span>
        </Link>
      ))}
    </div>
  );
}

/** What to do, numbered, the most money first. */
export function FindingsList({ list, money, note }: { list: { key: string; title: string; detail: string; action: string; href: string; amount: number }[]; money: (v: number) => string; note: string }) {
  return (
    <>
      <ol className="divide-y divide-[#EEF1EE]">
        {list.map((f, i) => (
          <li key={f.key} className="py-2.5 first:pt-0 last:pb-0">
            <Link href={f.href} className="group grid grid-cols-[1.25rem_1fr_auto] gap-x-2">
              <span className="text-sm font-bold tabular-nums text-[#8C1D18]">{i + 1}</span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-[#17251E] group-hover:underline">{f.title}</span>
                <span className="block text-xs text-[#5E6B63]">{f.detail}</span>
                <span className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-[#28583F]">{f.action}<ArrowRight size={12} aria-hidden data-print-hide /></span>
              </span>
              <span className="text-sm font-bold tabular-nums text-[#17251E]">{money(f.amount)}</span>
            </Link>
          </li>
        ))}
      </ol>
      {list.length > 1 ? <p className="mt-2 text-[11px] text-[#5E6B63]">{note}</p> : null}
    </>
  );
}

export const chip = (on: boolean) => `rounded-full border px-3 py-1 text-xs font-semibold ${on ? "border-[#173D2E] bg-[#173D2E] text-white" : "border-[#D5DDD6] bg-white text-[#3D4A42] hover:bg-[#F1F6F2]"}`;
