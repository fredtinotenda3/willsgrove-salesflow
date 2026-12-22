import Link from "next/link";
import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/**
 * Milestone 43 -- the standard page header: breadcrumbs, title, one-line purpose, an optional status and the page's
 * primary action(s). One job per page, said in one line under the title.
 */
export type Crumb = { label: string; href?: string };

export function PageHeader({ title, purpose, crumbs = [], status, actions }: { title: string; purpose: string; crumbs?: Crumb[]; status?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {crumbs.length ? (
          <nav aria-label="Breadcrumb">
            <ol className="flex flex-wrap items-center gap-1 text-xs text-stone-600">
              {crumbs.map((c, i) => (
                <li key={`${c.label}-${i}`} className="inline-flex items-center gap-1">
                  {i > 0 ? <ChevronRight className="h-3 w-3 text-stone-400" aria-hidden /> : null}
                  {c.href ? <Link href={c.href} className="rounded hover:text-[#173D2E] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">{c.label}</Link> : <span aria-current="page">{c.label}</span>}
                </li>
              ))}
            </ol>
          </nav>
        ) : null}
        <div className="mt-0.5 flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-bold text-[#17251E]">{title}</h1>
          {status}
        </div>
        <p className="mt-0.5 text-sm text-stone-600">{purpose}</p>
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
