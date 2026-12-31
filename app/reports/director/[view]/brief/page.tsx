import { redirect } from "next/navigation";

export const instant = false;

/** M92: the printed brief is the Director page itself (its Print button), so old links open that. */
export default async function DirectorBriefPrintPage({ params, searchParams }: { params: Promise<{ view: string }>; searchParams: Promise<{ week?: string }> }) {
  const [{ view }, { week }] = await Promise.all([params, searchParams]);
  redirect(`/reports/director/${encodeURIComponent(view)}${week ? `?week=${encodeURIComponent(week)}` : ""}`);
}
