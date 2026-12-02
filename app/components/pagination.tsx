import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { pageWindow } from "@/lib/pagination-window";

/**
 * Numbered pager shared by the list tables (every table shows at most 10
 * rows). Two flavours with the same look:
 *   <PaginationLinks>   server pages -- builds hrefs with `hrefFor(page)`
 *   <PaginationButtons> client pages -- calls `onPage(page)`
 */
export type PaginationInfo = { page: number; pageSize: number; totalItems: number; totalPages: number };

function rangeText({ page, pageSize, totalItems }: PaginationInfo, noun: string): string {
  if (totalItems === 0) return `No ${noun}`;
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(totalItems, page * pageSize);
  return `Showing ${first}–${last} of ${totalItems} ${noun}`;
}

const box = "inline-flex h-8 min-w-8 items-center justify-center rounded-lg border px-2 text-xs font-semibold tabular-nums transition";
const idle = `${box} border-gray-200 text-gray-600 hover:bg-gray-50`;
const current = `${box} border-[#28583F] bg-[#28583F] text-white`;
const disabled = `${box} pointer-events-none border-gray-100 text-gray-300`;

export function PaginationLinks({ info, hrefFor, noun = "records" }: { info: PaginationInfo; hrefFor: (page: number) => string; noun?: string }) {
  const { page, totalPages } = info;
  return (
    <div className="flex flex-col gap-3 border-t border-gray-100 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs text-gray-500">{rangeText(info, noun)}</p>
      {totalPages > 1 && (
        <nav aria-label="Pagination" className="flex flex-wrap items-center gap-1">
          {page > 1 ? <Link href={hrefFor(page - 1)} className={idle} aria-label="Previous page"><ChevronLeft size={14} /></Link> : <span className={disabled} aria-hidden><ChevronLeft size={14} /></span>}
          {pageWindow(page, totalPages).map((p, i) =>
            p === "gap" ? <span key={`gap-${i}`} className="px-1 text-xs text-gray-400">…</span>
            : p === page ? <span key={p} className={current} aria-current="page">{p}</span>
            : <Link key={p} href={hrefFor(p)} className={idle}>{p}</Link>
          )}
          {page < totalPages ? <Link href={hrefFor(page + 1)} className={idle} aria-label="Next page"><ChevronRight size={14} /></Link> : <span className={disabled} aria-hidden><ChevronRight size={14} /></span>}
        </nav>
      )}
    </div>
  );
}

export function PaginationButtons({ info, onPage, noun = "records", disabled: busy = false }: { info: PaginationInfo; onPage: (page: number) => void; noun?: string; disabled?: boolean }) {
  const { page, totalPages } = info;
  return (
    <div className="flex flex-col gap-3 border-t border-gray-100 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs text-gray-500">{rangeText(info, noun)}</p>
      {totalPages > 1 && (
        <nav aria-label="Pagination" className="flex flex-wrap items-center gap-1">
          <button type="button" onClick={() => onPage(page - 1)} disabled={busy || page <= 1} className={page <= 1 ? disabled : idle} aria-label="Previous page"><ChevronLeft size={14} /></button>
          {pageWindow(page, totalPages).map((p, i) =>
            p === "gap" ? <span key={`gap-${i}`} className="px-1 text-xs text-gray-400">…</span>
            : <button key={p} type="button" onClick={() => onPage(p)} disabled={busy || p === page} aria-current={p === page ? "page" : undefined} className={p === page ? current : idle}>{p}</button>
          )}
          <button type="button" onClick={() => onPage(page + 1)} disabled={busy || page >= totalPages} className={page >= totalPages ? disabled : idle} aria-label="Next page"><ChevronRight size={14} /></button>
        </nav>
      )}
    </div>
  );
}
