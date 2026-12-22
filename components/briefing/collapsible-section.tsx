"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * Milestone 44 -- a section that is open on tablet and desktop and starts collapsed on a phone, so the brief, Needs you
 * and Money come first there. Native <details>: keyboard-accessible, works without JavaScript (it then stays open),
 * and the print stylesheet opens it.
 */
export function CollapsibleSection({ id, labelledBy, className, summary, children, phoneOpen = false }: { id: string; labelledBy: string; className?: string; summary: ReactNode; children: ReactNode; phoneOpen?: boolean }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (phoneOpen || !ref.current) return;
    // Do not fight a reader who jumped here by a link (#section): keep that one open.
    if (window.location.hash === `#${id}`) return;
    if (window.matchMedia("(max-width: 639px)").matches) ref.current.open = false;
  }, [id, phoneOpen]);
  return (
    <details ref={ref} id={id} open aria-labelledby={labelledBy} className={`group/section ${className ?? ""}`}>
      <summary className="flex cursor-pointer list-none items-start justify-between gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E] [&::-webkit-details-marker]:hidden">
        <div className="min-w-0">{summary}</div>
        <span aria-hidden className="mt-1 shrink-0 text-xs font-semibold text-stone-600 group-open/section:hidden">Show</span>
        <span aria-hidden className="mt-1 hidden shrink-0 text-xs font-semibold text-stone-600 group-open/section:inline">Hide</span>
      </summary>
      {children}
    </details>
  );
}
