import { notFound } from "next/navigation";
import { fixtureAllowed, fixtureBriefing } from "@/lib/director/fixture";
import { DirectorBriefView } from "../_components/director-brief";
import { ControlBar, DirectorAnalysisView } from "@/components/briefing/sections";
import { PrintBrief } from "@/components/briefing/print-brief";

/**
 * Milestone 42 -- DEVELOPMENT ONLY. Renders the Director briefing from invented sample data so the layout can be
 * screenshotted at fixed widths (1440 / 1024 / 390). Reads and writes no database. In production it is a 404.
 */
export const instant = false;

export default function DirectorFixturePage() {
  if (!fixtureAllowed(process.env.NODE_ENV)) notFound();
  const { brief, analysis, title } = fixtureBriefing();
  return (
    <main className="mx-auto max-w-[1440px] space-y-5 bg-[#F7F8F6] p-4 sm:p-8">
      <p role="note" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-semibold text-amber-900">
        Sample data for layout checks only. Development build; this page does not exist in production.
      </p>
      <ControlBar
        periodLabel={title}
        comparisonLabel="Monday 14 Dec (sample)"
        generatedAt="2026-12-21T12:00:00.000Z"
        periods={[
          { key: "day", label: "Day", href: "#", active: true },
          { key: "week", label: "Week", href: "#", active: false },
          { key: "month", label: "Month", href: "#", active: false },
        ]}
        completeness={{ percent: brief.completeness.percent, gaps: brief.completeness.tasks.length }}
        exportHref="#"
        printHref="#b-brief"
      />
      <DirectorBriefView brief={brief} title={title} />
      <DirectorAnalysisView a={analysis} />
      <section aria-label="Print layout (sample)" className="rounded-xl border border-dashed border-stone-300 bg-white p-6">
        <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-stone-600">Print layout (one A4 page)</p>
        <PrintBrief brief={brief} insights={analysis.insights} periodLabel={title} comparisonLabel="Monday 14 Dec (sample)" generatedAt="2026-12-21T12:00:00.000Z" />
      </section>
    </main>
  );
}
