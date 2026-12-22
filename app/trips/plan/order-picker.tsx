"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import type { PlannableOrder } from "@/lib/trips/plan";

/**
 * Milestone 19A -- the "tick the invoices" table shared by the Plan trip
 * screen and "Add invoice" on a planned trip. Ten rows a page; ticks persist
 * across pages and searches. The first column is a plain row number.
 */

export const PICKER_PAGE_SIZE = 10;

export function OrderPicker({ orders, selected, onToggle, onToggleMany, disabled }: { orders: PlannableOrder[]; selected: ReadonlySet<string>; onToggle: (id: string) => void; onToggleMany: (ids: string[], on: boolean) => void; disabled?: boolean }) {
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter((o) => [o.reference, o.customerName, o.locationLabel ?? "", ...o.invoiceNumbers].some((v) => v.toLowerCase().includes(q)));
  }, [orders, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / PICKER_PAGE_SIZE));
  const current = Math.min(page, pages);
  const rows = filtered.slice((current - 1) * PICKER_PAGE_SIZE, current * PICKER_PAGE_SIZE);
  const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.orderId));

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <label className="relative">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-2.5 text-gray-500" />
          <input value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="Search order, invoice, customer or place" aria-label="Search invoiced orders" className="h-8 w-72 rounded-md border border-gray-200 pl-8 pr-2 text-xs" />
        </label>
        <p className="text-[11px] text-gray-500">{filtered.length} order(s) waiting for a trip{query ? " match" : ""} · {selected.size} ticked</p>
      </div>
      <div className="overflow-x-auto rounded-lg border border-gray-100">
        <table className="w-full text-left text-xs">
          <thead className="bg-gray-50/70 text-[10px] uppercase tracking-wider text-gray-500">
            <tr>
              <th className="w-10 px-3 py-2.5 font-semibold">
                <input type="checkbox" aria-label="Tick every order on this page" checked={allOnPage} disabled={disabled || rows.length === 0} onChange={(e) => onToggleMany(rows.map((r) => r.orderId), e.target.checked)} />
              </th>
              <th className="w-10 px-3 py-2.5 font-semibold">#</th>
              <th className="px-3 py-2.5 font-semibold">Order · invoice</th>
              <th className="px-3 py-2.5 font-semibold">Customer</th>
              <th className="px-3 py-2.5 font-semibold">Drop (place)</th>
              <th className="px-3 py-2.5 text-right font-semibold">Value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {rows.length === 0 ? (
              <tr><td colSpan={6} className="px-3 py-8 text-center text-gray-500">{orders.length === 0 ? "No invoiced order is waiting for a trip." : "No order matches the search."}</td></tr>
            ) : (
              rows.map((o, i) => (
                <tr key={o.orderId} className={selected.has(o.orderId) ? "bg-emerald-50/50" : "hover:bg-gray-50/60"}>
                  <td className="px-3 py-2"><input type="checkbox" aria-label={`Tick ${o.reference}`} checked={selected.has(o.orderId)} disabled={disabled} onChange={() => onToggle(o.orderId)} /></td>
                  <td className="px-3 py-2 tabular-nums text-gray-500">{(current - 1) * PICKER_PAGE_SIZE + i + 1}</td>
                  <td className="px-3 py-2"><span className="font-semibold text-[#173D2E]">{o.reference}</span><span className="block text-[10px] text-gray-500">{o.invoiceNumbers.length ? o.invoiceNumbers.join(", ") : "invoice number not recorded"}</span></td>
                  <td className="px-3 py-2 text-gray-700">{o.customerName}</td>
                  <td className="px-3 py-2 text-gray-600">{o.locationLabel ?? <span className="text-gray-500">address not recorded</span>}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{o.value === null ? <span className="text-gray-500">no price</span> : `${o.currency} ${Number(o.value).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 pt-3 text-xs text-gray-500">
          <button type="button" aria-label="Previous page" disabled={current <= 1} onClick={() => setPage(current - 1)} className="rounded-md border border-gray-200 p-1.5 disabled:opacity-40"><ChevronLeft size={14} /></button>
          <span>Page {current} of {pages}</span>
          <button type="button" aria-label="Next page" disabled={current >= pages} onClick={() => setPage(current + 1)} className="rounded-md border border-gray-200 p-1.5 disabled:opacity-40"><ChevronRight size={14} /></button>
        </div>
      )}
    </div>
  );
}
