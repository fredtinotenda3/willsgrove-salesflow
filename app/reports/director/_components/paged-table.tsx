"use client";

import { useState } from "react";
import { PaginationButtons } from "@/app/components/pagination";

/**
 * Milestone 17C -- a report table that shows 10 rows per page on screen but
 * prints every row (the A4 print of a Director view must be complete).
 */
export function PagedTable({ columns, rows, emptyText, note }: { columns: string[]; rows: string[][]; emptyText: string; note?: string }) {
  const [page, setPage] = useState(1);
  const size = 10;
  const totalPages = Math.max(1, Math.ceil(rows.length / size));
  if (rows.length === 0) return <p className="px-4 py-3 text-xs text-gray-500">{emptyText}</p>;
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-400">
            <tr>{columns.map((c, i) => <th key={i} scope="col" className="px-4 py-2 font-semibold">{c}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {rows.map((r, i) => (
              <tr key={i} className={i >= (page - 1) * size && i < page * size ? "" : "hidden print:table-row"}>
                {r.map((cell, j) => <td key={j} className={`px-4 py-2 ${j === 0 ? "font-semibold text-[#17251E]" : "text-gray-600"} tabular-nums`}>{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {note ? <p className="px-4 py-2 text-[11px] text-gray-500">{note}</p> : null}
      {rows.length > size ? (
        <div data-print-hide>
          <PaginationButtons info={{ page, pageSize: size, totalItems: rows.length, totalPages }} onPage={setPage} noun="rows" />
        </div>
      ) : null}
    </div>
  );
}
