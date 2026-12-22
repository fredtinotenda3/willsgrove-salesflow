import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { buildDirectorReport } from "@/lib/director/build";
import { hasPricePermission } from "@/lib/pricing/access";
import { loadPriceActor } from "@/lib/pricing/guard";
import { isDirectorView, resolveDirectorPeriod } from "@/lib/director/period";
import { DirectorShell } from "../_components/director-shell";
import { DirectorReportView } from "../_components/report-view";
import { DirectorEvidence } from "../_components/evidence";
import { DirectorAnalysisSkeleton } from "@/components/briefing/sections";

/**
 * Milestone 18 -- one Director tab: a business day (mon..sun) or the weekly
 * summary, for the week given by ?week= (any date in it; default this week).
 * Management-only: the page redirects other roles (UX); the export and every
 * data route re-check the role server-side.
 */
export const instant = false;

export default async function DirectorViewPage({ params, searchParams }: { params: Promise<{ view: string }>; searchParams: Promise<{ week?: string; date?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const { view } = await params;
  // Old M17C links (daily / week-start / mid-week / week-end) open the new tabs.
  if (view === "daily") redirect("/reports/director");
  if (view === "week-start" || view === "mid-week" || view === "week-end") redirect("/reports/director/week");
  if (!isDirectorView(view)) notFound();
  const sp = await searchParams;
  const now = new Date();
  const { anchor, weekStart } = resolveDirectorPeriod(view, sp.week ?? sp.date ?? null, now);
  // Cost, margin and contribution in the briefing follow the prices permission, decided here on the server.
  const actor = await loadPriceActor(user.id);
  const canSeeCosts = actor !== null && actor.status === "ACTIVE" && hasPricePermission(actor);
  const report = await buildDirectorReport(view, anchor, now, false, { canSeeCosts });
  return (
    <DirectorShell view={view} weekStart={weekStart} anchor={anchor} showSunday={false}>
      <DirectorReportView
        report={report}
        evidence={
          report.future ? null : (
            <Suspense fallback={<DirectorAnalysisSkeleton />}>
              <DirectorEvidence view={view} anchor={anchor} nowIso={report.generatedAt} canSeeCosts={canSeeCosts} />
            </Suspense>
          )
        }
      />
    </DirectorShell>
  );
}
