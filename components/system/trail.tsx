import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { trailCrumbs } from "@/lib/ui/breadcrumbs";

/** Milestone 46 -- the breadcrumb line in each page's top bar: section, linked list pages, current page. */
export function Trail({ parts, className = "" }: { parts: string[]; className?: string }) {
  const crumbs = trailCrumbs(parts);
  return (
    <nav aria-label="Breadcrumb" className={className}>
      <ol className="flex flex-wrap items-center gap-1 text-xs text-[#5E6B63]">
        {crumbs.map((c, i) => (
          <li key={`${c.label}-${i}`} className="inline-flex items-center gap-1">
            {i > 0 ? <ChevronRight className="h-3 w-3 text-stone-400" aria-hidden /> : null}
            {c.href ? (
              <Link href={c.href} className="rounded hover:text-[#173D2E] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
                {c.label}
              </Link>
            ) : (
              <span aria-current={i === crumbs.length - 1 ? "page" : undefined}>{c.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
