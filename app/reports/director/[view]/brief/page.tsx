import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getCurrentUser } from "@/lib/auth/current-user";
import { buildDirectorReport } from "@/lib/director/build";
import { isDirectorView, resolveDirectorPeriod } from "@/lib/director/period";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { PrintButton } from "@/app/reports/management/pack/print-button";
import { DirectorBriefView } from "../../_components/director-brief";
import { InsightsSection } from "@/components/briefing/sections";

/**
 * Milestone 42 -- the printable brief: one A4-friendly page with the two-minute brief, the money ladder, Needs you,
 * completeness, Money and Insights. Same access rules as the Director page; costs follow the prices permission.
 */
export const instant = false;

const PRINT_CSS = `
@page { size: A4; margin: 12mm; }
@media print {
  [data-print-hide] { display: none !important; }
  body { background: #fff !important; }
  section, li { break-inside: avoid; }
  details > *:not(summary) { display: block !important; }
  a { color: inherit !important; text-decoration: none !important; }
}`;

export default async function DirectorBriefPrintPage({ params, searchParams }: { params: Promise<{ view: string }>; searchParams: Promise<{ week?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const { view } = await params;
  if (!isDirectorView(view)) notFound();
  const sp = await searchParams;
  const now = new Date();
  const { anchor, weekStart } = resolveDirectorPeriod(view, sp.week ?? null, now);
  const actor = await loadPriceActor(user.id);
  const canSeeCosts = actor !== null && actor.status === "ACTIVE" && hasPricePermission(actor);
  const report = await buildDirectorReport(view, anchor, now, false, { canSeeCosts });
  return (
    <main className="mx-auto max-w-[960px] bg-white p-4 sm:p-8 print:max-w-none print:p-0">
      <style>{PRINT_CSS}</style>
      <div className="mb-4 flex items-center justify-between gap-2" data-print-hide>
        <Link href={`/reports/director/${view}?week=${view === "month" ? anchor : weekStart}`} className="inline-flex min-h-[44px] items-center gap-1.5 text-sm font-semibold text-[#1F5135]">
          <ArrowLeft className="h-4 w-4" aria-hidden /> Back to the Director page
        </Link>
        <PrintButton />
      </div>
      <header className="mb-4 border-b border-stone-200 pb-3">
        <p className="text-xs uppercase tracking-wider text-stone-500">Willsgrove SalesFlow · Director brief</p>
        <h1 className="text-xl font-bold text-[#17251E]">{report.currentLabel}</h1>
        <p className="text-xs text-stone-500">
          Compared with {report.priorLabel}. Printed from data at {new Date(report.generatedAt).toLocaleString("en-GB", { timeZone: "Africa/Harare" })} (Harare). Demo data excluded.
        </p>
      </header>
      {report.future || !report.brief ? (
        <p className="text-sm text-stone-600">{report.notes[0] ?? "Nothing to brief for this period yet."}</p>
      ) : (
        <div className="space-y-5">
          <DirectorBriefView brief={report.brief} title={report.currentLabel} />
          {report.analysis ? <InsightsSection a={report.analysis} /> : null}
          <p className="text-[11px] text-stone-500">
            Bases: Actual = recorded; Settled = trip costs final; Provisional = not settled, cash advance stands in for cost; Estimated = some lines unpriced; Pending = waiting for a decision, not a loss; Missing = input not recorded; Unavailable = not tracked. USD only; other currencies are counted, never added. Contribution excludes overheads.
          </p>
        </div>
      )}
    </main>
  );
}
