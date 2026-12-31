"use client";

import { useMemo, useState } from "react";
import { PagedRowsTable } from "@/app/components/excel-table";
import { XL } from "@/app/components/xl";
import { Input } from "@/components/ui/input";
import type { BridgeKey } from "@/lib/insights/core";
import type { ProductRow } from "@/lib/insights/product-rows";

/** Milestone 89 -- ordered against invoiced, one line per product. Filter by the reason, search by name, ten lines a page. */
const money = (currency: string, v: string | number) => {
  const n = Number(v);
  return `${n < 0 ? "-" : ""}${currency === "USD" ? "$" : `${currency} `}${Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const signed = (currency: string, v: string | number) => `${Number(v) > 0 ? "+" : ""}${money(currency, v)}`;

export function ProductTable({ rows, reasons, totals, currency }: { rows: ProductRow[]; reasons: { key: BridgeKey; label: string; amount: string }[]; /** Exact totals: adding the rounded rows can be a cent off. */ totals: { orderValue: string; invoiceValue: string; difference: string }; currency: string }) {
  const [reason, setReason] = useState<BridgeKey | "all">("all");
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows.filter((r) => (reason === "all" || r.reasons[reason] !== undefined) && (!q || r.product.toLowerCase().includes(q)));
    return reason === "all" ? list : [...list].sort((a, b) => Math.abs(Number(b.reasons[reason])) - Math.abs(Number(a.reasons[reason])));
  }, [rows, reason, query]);
  const amount = (r: ProductRow) => (reason === "all" ? r.difference : r.reasons[reason]!);
  const sum = (pick: (r: ProductRow) => string) => shown.reduce((t, r) => t + Math.round(Number(pick(r)) * 100), 0) / 100;
  const whole = query.trim() === "";
  const all = whole && reason === "all";
  const total = {
    order: all ? totals.orderValue : sum((r) => r.orderValue),
    invoice: all ? totals.invoiceValue : sum((r) => r.invoiceValue),
    amount: all ? totals.difference : whole ? reasons.find((r) => r.key === reason)!.amount : sum(amount),
  };
  const tab = (key: BridgeKey | "all", label: string, count: number) => (
    <button key={key} type="button" aria-pressed={reason === key} onClick={() => setReason(key)} className={`rounded-full border px-3 py-1 text-xs font-semibold ${reason === key ? "border-[#173D2E] bg-[#173D2E] text-white" : "border-[#D5DCD5] bg-white text-[#26352D] hover:bg-[#F1F6F2]"}`}>
      {label} <span className="tabular-nums opacity-75">{count}</span>
    </button>
  );
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show products by reason">
          {tab("all", "All products", rows.length)}
          {reasons.map((r) => tab(r.key, r.label, rows.filter((x) => x.reasons[r.key] !== undefined).length))}
        </div>
        <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a product" aria-label="Find a product" className="h-8 w-full text-xs sm:w-52" />
      </div>
      {shown.length === 0 ? <p className="px-4 pb-4 text-xs text-[#5E6B63]">No product matches.</p> : (
        <PagedRowsTable
          key={`${reason}|${query}`}
          noun="products"
          minWidth={820}
          colgroup={<colgroup><col style={{ width: "27%" }} /><col style={{ width: "12%" }} /><col style={{ width: "12%" }} /><col style={{ width: "14%" }} /><col style={{ width: "11%" }} /><col style={{ width: "11%" }} /><col style={{ width: "13%" }} /></colgroup>}
          head={<tr>{["Product", "Ordered", "Invoiced", "Supplied", "Order value", "Invoice value", reason === "all" ? "Difference" : reasons.find((r) => r.key === reason)!.label].map((h) => <th key={h} scope="col" className={XL.th}>{h}</th>)}</tr>}
          rows={shown.map((r) => (
            <tr key={r.key} className={XL.row}>
              <th scope="row" className={`${XL.tdLeft} font-semibold`}>{r.product}</th>
              <td className={XL.td}>{Number(r.ordered) === 0 ? "—" : `${r.ordered} ${r.unit}`}</td>
              <td className={XL.td}>{Number(r.invoiced) === 0 ? "—" : `${r.invoiced} ${r.unit}`}</td>
              <td className={XL.td}>
                {r.suppliedPercent === null ? <span className="text-[#5E6B63]">{r.reasons.unit === undefined ? "not ordered" : "other unit"}</span> : (
                  <span className="flex items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#F3D6D2]" aria-hidden><span className="block h-full rounded-full bg-[#1F7A4D]" style={{ width: `${r.suppliedPercent}%` }} /></span>
                    <span className="w-9 text-right">{r.suppliedPercent}%</span>
                  </span>
                )}
              </td>
              <td className={`${XL.td} text-right!`}>{money(currency, r.orderValue)}</td>
              <td className={`${XL.td} text-right!`}>{money(currency, r.invoiceValue)}</td>
              <td className={`${XL.td} text-right! font-semibold ${Number(amount(r)) < 0 ? "text-red-800!" : ""}`}>{Number(amount(r)) === 0 ? "—" : signed(currency, amount(r))}</td>
            </tr>
          ))}
          footer={
            <tr className="bg-[#F3F6F3] font-bold">
              <td className={XL.tdLeft} colSpan={4}>Total of {shown.length} product{shown.length === 1 ? "" : "s"}</td>
              <td className={`${XL.td} text-right!`}>{money(currency, total.order)}</td>
              <td className={`${XL.td} text-right!`}>{money(currency, total.invoice)}</td>
              <td className={`${XL.td} text-right!`}>{signed(currency, total.amount)}</td>
            </tr>
          }
        />
      )}
    </div>
  );
}
