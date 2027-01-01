"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { PaginationButtons } from "@/app/components/pagination";

/**
 * Milestone 93 -- the table behind a report: click a heading to sort, the name opens the record, every row prints. Cells
 * are plain values; the kind of the column decides how they look, so money reads the same in every report. An empty value
 * says so in words and always sorts last: not known is not zero.
 */
export type Column = { label: string; kind: "text" | "date" | "money" | "percent" | "count"; /** Shown for null. */ empty?: string; /** Red when below zero. */ signed?: boolean };
export type Row = { key: string; href?: string | null; cells: (string | number | null)[]; /** A line under the name. */ note?: string };

const TWO = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
function show(v: string | number | null, c: Column, currency: string): string {
  if (v === null) return c.empty ?? "Not known";
  if (c.kind === "date") return new Date(`${v}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
  if (typeof v === "string") return v;
  if (c.kind === "money") return `${v < 0 ? "-" : ""}${currency === "USD" ? "$" : `${currency} `}${Math.abs(v).toLocaleString("en-US", TWO)}`;
  return c.kind === "percent" ? `${v.toLocaleString("en-US")}%` : v.toLocaleString("en-US");
}

export function DataTable({ columns, rows, sort, empty, noun = "rows", pageSize = 12, total, currency = "USD" }: { columns: Column[]; rows: Row[]; /** Index of the column the rows arrive sorted by, and its direction. */ sort?: { column: number; down: boolean }; empty: string; noun?: string; pageSize?: number; /** Written under the columns it belongs to. */ total?: (string | number | null)[]; currency?: string }) {
  const [by, setBy] = useState(sort ?? null);
  const [page, setPage] = useState(1);
  const sorted = useMemo(() => {
    if (!by) return rows;
    return [...rows].sort((a, b) => {
      const x = a.cells[by.column] ?? null, y = b.cells[by.column] ?? null;
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      const d = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y));
      return by.down ? -d : d;
    });
  }, [rows, by]);
  if (rows.length === 0) return <p className="py-8 text-center text-sm text-[#5E6B63]">{empty}</p>;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const at = Math.min(page, pages);
  const right = (c: Column) => (c.kind === "text" ? "text-left" : c.kind === "date" ? "text-left whitespace-nowrap" : "text-right tabular-nums whitespace-nowrap");
  return (
    <div>
      <div className="overflow-x-auto rounded-lg border border-[#E8EBE6]">
        <table className="w-full text-xs text-[#17251E]">
          <thead>
            <tr>
              {columns.map((c, i) => (
                <th key={c.label} scope="col" aria-sort={by?.column === i ? (by.down ? "descending" : "ascending") : undefined} className={`px-3 py-2 ${right(c)}`}>
                  <button type="button" onClick={() => { setPage(1); setBy({ column: i, down: by?.column === i ? !by.down : c.kind !== "text" }); }} className="inline-flex items-center gap-1 font-[inherit] hover:underline">
                    {c.label}
                    {by?.column === i ? by.down ? <ArrowDown size={12} aria-hidden /> : <ArrowUp size={12} aria-hidden /> : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r, i) => (
              <tr key={r.key} className={i >= (at - 1) * pageSize && i < at * pageSize ? "" : "hidden print:table-row"}>
                {r.cells.map((v, j) => {
                  const c = columns[j]!;
                  const text = show(v, c, currency);
                  return (
                    <td key={c.label} className={`border-t border-[#EEF1EE] px-3 py-1.5 ${right(c)} ${v === null ? "text-[#5E6B63]" : c.signed && typeof v === "number" && v < 0 ? "font-semibold text-red-800" : c.signed ? "font-semibold" : ""} ${j === 0 ? "min-w-40" : ""}`}>
                      {j === 0 && r.href ? <Link href={r.href} className="font-semibold text-[#173D2E] hover:underline">{text}</Link> : text}
                      {j === 0 && r.note ? <span className="block text-[11px] text-[#5E6B63]">{r.note}</span> : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {total ? <tfoot><tr className="border-t-2 border-[#C3CCC4] font-bold">{columns.map((c, i) => <td key={c.label} className={`px-3 py-2 ${right(c)}`}>{total[i] === null || total[i] === undefined || total[i] === "" ? "" : show(total[i]!, c, currency)}</td>)}</tr></tfoot> : null}
        </table>
      </div>
      {rows.length > pageSize ? <div data-print-hide><PaginationButtons info={{ page: at, pageSize, totalItems: rows.length, totalPages: pages }} onPage={setPage} noun={noun} /></div> : null}
    </div>
  );
}
