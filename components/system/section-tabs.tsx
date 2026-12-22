import Link from "next/link";

/**
 * Milestone 47 -- tabs that join a few related pages into one place (each tab is its own URL, so links, bookmarks
 * and permissions stay exactly as they were). The current tab is marked with aria-current and a heavier style,
 * not colour alone.
 */
export type SectionTab = { label: string; href: string };

export function SectionTabs({ tabs, current, label }: { tabs: readonly SectionTab[]; current: string; label: string }) {
  return (
    <nav aria-label={label} className="border-b border-[#E8EBE6] bg-white px-4 md:px-8">
      <ul className="-mb-px flex gap-1 overflow-x-auto">
        {tabs.map((t) => {
          const on = t.href === current;
          return (
            <li key={t.href}>
              <Link
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={`inline-block whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#173D2E] ${
                  on ? "border-[#173D2E] font-semibold text-[#17251E]" : "border-transparent text-[#5E6B63] hover:border-[#D9E2D3] hover:text-[#17251E]"
                }`}
              >
                {t.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
