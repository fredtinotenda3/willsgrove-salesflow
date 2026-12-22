import { buildDirectorAnalysis } from "@/lib/director/analysis-build";
import { DirectorAnalysisView } from "@/components/briefing/sections";
import { StateBlock } from "@/components/system/state-block";
import type { DirectorView } from "@/lib/director/period";

/**
 * Milestone 44 -- the Director's evidence sections, rendered inside a Suspense boundary so the brief, Needs you and
 * Money show first. `nowIso` is the instant the brief used, so both read the same window (and share its facts through
 * the per-render cache). Cost figures follow `canSeeCosts`, decided on the server by the page.
 */
export async function DirectorEvidence({ view, anchor, nowIso, canSeeCosts }: { view: DirectorView; anchor: string; nowIso: string; canSeeCosts: boolean }) {
  // Only the data load is guarded here; rendering errors would need an error boundary, not try/catch.
  let a: Awaited<ReturnType<typeof buildDirectorAnalysis>>;
  try {
    a = await buildDirectorAnalysis(view, anchor, new Date(nowIso), false, canSeeCosts);
  } catch (error) {
    console.error("[director] evidence sections failed", error);
    return <StateBlock kind="error" title="The evidence sections could not be loaded" cause="The brief, Needs you and Money above are complete. Reload the page to try the rest again; if it keeps failing, the Excel export still has every figure." />;
  }
  if (!a) return null;
  return <DirectorAnalysisView a={a} />;
}
