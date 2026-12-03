import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/current-user";
import { buildDirectorReport } from "@/lib/director/build";
import { isDirectorView } from "@/lib/director/period";
import { DirectorShell } from "../_components/director-shell";
import { DirectorReportView } from "../_components/report-view";

/**
 * Milestone 17C -- one Director view (daily / Monday / Wednesday / Friday).
 * Management-only: the page redirects other roles (UX), and the export and
 * every data route re-check the role server-side.
 */
export const instant = false;

export default async function DirectorViewPage({ params, searchParams }: { params: Promise<{ view: string }>; searchParams: Promise<{ date?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.role !== "SALES_MANAGER" && user.role !== "ADMINISTRATOR") redirect("/reports");
  const { view } = await params;
  if (!isDirectorView(view)) notFound();
  const sp = await searchParams;
  const report = await buildDirectorReport(view, new Date(), sp.date ?? null, false);
  return (
    <DirectorShell view={view} anchor={report.anchorDate}>
      <DirectorReportView report={report} />
    </DirectorShell>
  );
}
