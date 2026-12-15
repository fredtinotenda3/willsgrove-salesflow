"use client";

import { cloneElement, isValidElement, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { PaginationButtons } from "@/app/components/pagination";

/**
 * Milestone 18 -- the shared "spreadsheet" table look: gridlines on every
 * cell, compact fixed-height rows, a shaded header, centred content, a row
 * number column, 10 rows per page on screen (every row prints), and an
 * optional collapsible frame. Used by the order lines, picking, Director,
 * profitability and planner tables so they all read the same.
 */

export const XL = {
  wrap: "overflow-x-auto",
  table: "w-full border-collapse text-xs tabular-nums",
  th: "border border-[#D9DED9] bg-[#EEF2EE] px-2 py-1.5 text-center text-[11px] font-semibold text-[#17251E] whitespace-nowrap",
  td: "border border-[#E3E7E3] px-2 py-1 text-center align-middle text-[#26352D]",
  tdLeft: "border border-[#E3E7E3] px-2 py-1 text-left align-middle text-[#26352D]",
  num: "border border-[#D9DED9] bg-[#F5F7F5] px-2 py-1 text-center text-[11px] font-semibold text-gray-500 w-10",
  row: "h-8 even:bg-[#FAFBFA] hover:bg-[#F1F6F2]",
};

export function CollapsibleCard({ title, subtitle, count, defaultOpen = true, actions, children, id }: { title: ReactNode; subtitle?: ReactNode; count?: number | string; defaultOpen?: boolean; actions?: ReactNode; children: ReactNode; id?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const bodyId = `${id ?? "section"}-body`;
  return (
    <section className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white" id={id}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={bodyId} className="flex min-w-0 items-center gap-2 text-left">
          <ChevronDown size={16} className={`shrink-0 text-gray-500 transition-transform ${open ? "" : "-rotate-90"}`} aria-hidden />
          <span className="min-w-0">
            <span className="text-sm font-bold text-[#17251E]">{title}</span>
            {count !== undefined ? <span className="ml-2 rounded-full bg-[#E8F3EC] px-2 py-0.5 text-[10px] font-semibold text-[#1F7A4D]">{count}</span> : null}
            {subtitle ? <span className="block text-[11px] font-normal text-gray-500">{subtitle}</span> : null}
          </span>
        </button>
        {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
      </div>
      <div id={bodyId} hidden={!open} className="print:block">
        {children}
      </div>
    </section>
  );
}

export function PagedTable({ columns, rows, emptyText, note, numbered = true, pageSize = 10, leftAlignFirst = false, rowHrefs }: { columns: string[]; rows: string[][]; emptyText: string; note?: string; numbered?: boolean; pageSize?: number; leftAlignFirst?: boolean; rowHrefs?: (string | null)[] }) {
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, totalPages);
  if (rows.length === 0) return emptyText ? <p className="px-4 py-3 text-xs text-gray-500">{emptyText}</p> : null;
  return (
    <div>
      <div className={XL.wrap}>
        <table className={XL.table}>
          <thead>
            <tr>
              {numbered ? <th scope="col" className={XL.th}>#</th> : null}
              {columns.map((c, i) => <th key={i} scope="col" className={XL.th}>{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={`${XL.row} ${i >= (current - 1) * pageSize && i < current * pageSize ? "" : "hidden print:table-row"}`}>
                {numbered ? <td className={XL.num}>{i + 1}</td> : null}
                {r.map((cell, j) => <td key={j} className={j === 0 && leftAlignFirst ? `${XL.tdLeft} font-semibold` : j === 0 ? `${XL.td} font-semibold` : XL.td}>{j === 0 && rowHrefs?.[i] ? <Link href={rowHrefs[i]!} className="font-semibold text-[#173D2E] underline decoration-[#173D2E]/30 underline-offset-2 hover:decoration-[#173D2E]">{cell}</Link> : cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {note ? <p className="px-4 py-2 text-[11px] text-gray-500">{note}</p> : null}
      {rows.length > pageSize ? (
        <div data-print-hide>
          <PaginationButtons info={{ page: current, pageSize, totalItems: rows.length, totalPages }} onPage={setPage} noun="rows" />
        </div>
      ) : null}
    </div>
  );
}

/**
 * A spreadsheet-style table whose rows are rendered by the caller (server
 * components, interactive cells, anything) and paged here: 10 rows per page
 * on screen, every row in print. `rows` must be <tr> elements with keys.
 */
export function PagedRowsTable({ head, rows, colgroup, footer, pageSize = 10, noun = "rows", minWidth }: { head: ReactNode; rows: ReactNode[]; colgroup?: ReactNode; footer?: ReactNode; pageSize?: number; noun?: string; minWidth?: number }) {
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, totalPages);
  return (
    <div>
      <div className={XL.wrap}>
        <table className={`${XL.table} table-fixed`} style={minWidth ? { minWidth } : undefined}>
          {colgroup}
          <thead>{head}</thead>
          <tbody>
            {rows.map((r, i) => (
              <PageSlot key={i} visible={i >= (current - 1) * pageSize && i < current * pageSize}>
                {r}
              </PageSlot>
            ))}
          </tbody>
          {footer ? <tfoot>{footer}</tfoot> : null}
        </table>
      </div>
      {rows.length > pageSize ? (
        <div data-print-hide>
          <PaginationButtons info={{ page: current, pageSize, totalItems: rows.length, totalPages }} onPage={setPage} noun={noun} />
        </div>
      ) : null}
    </div>
  );
}

/** Hides an off-page row on screen (kept for print). Rows are <tr> elements; their contents are untouched. */
function PageSlot({ visible, children }: { visible: boolean; children: ReactNode }) {
  if (visible || !isValidElement<{ className?: string }>(children)) return visible ? <>{children}</> : null;
  return cloneElement(children, { className: `${children.props.className ?? ""} hidden print:table-row` });
}
