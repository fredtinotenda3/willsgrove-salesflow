import Link from "next/link";
import { AlertTriangle, CircleDashed, CircleHelp, FileQuestion, Inbox, Loader2, Settings2, XCircle } from "lucide-react";
import { STATE_META, type StateKind } from "@/lib/ui/states";

/**
 * Milestone 43 -- an honest state: what the screen shows instead of numbers when there are none to show. Always a text
 * label and an icon (never colour alone), the cause in one sentence, and a link to the fix where one exists.
 */
const ICON = { empty: Inbox, "not-configured": Settings2, missing: FileQuestion, partial: AlertTriangle, unavailable: CircleHelp, processing: Loader2, error: XCircle, awaiting: CircleDashed } as const;
const TONE = { neutral: "border-stone-200 bg-stone-50 text-stone-700", amber: "border-amber-300 bg-amber-50 text-amber-900", red: "border-red-200 bg-red-50 text-red-900", blue: "border-sky-200 bg-sky-50 text-sky-900" } as const;

export function StateBlock({ kind, title, cause, fix, compact = false }: { kind: StateKind; title: string; cause: string; fix?: { label: string; href: string }; compact?: boolean }) {
  const meta = STATE_META[kind];
  const Icon = ICON[kind];
  return (
    <div role={kind === "error" ? "alert" : "status"} className={`rounded-xl border ${TONE[meta.tone]} ${compact ? "p-3" : "p-4"}`}>
      <p className="flex items-center gap-2 text-sm font-semibold">
        <Icon className={`h-4 w-4 shrink-0 ${kind === "processing" ? "motion-safe:animate-spin" : ""}`} aria-hidden />
        <span className="sr-only">{meta.label}: </span>
        {title}
      </p>
      <p className="mt-1 text-sm opacity-90">{cause}</p>
      {fix ? (
        <Link href={fix.href} className="mt-2 inline-flex min-h-[36px] items-center text-sm font-semibold text-[#173D2E] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
          {fix.label}
        </Link>
      ) : null}
    </div>
  );
}
