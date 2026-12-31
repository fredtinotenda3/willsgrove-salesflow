"use client";

import Link from "next/link";
import { useState } from "react";
import { PagedRowsTable } from "@/app/components/excel-table";
import { XL } from "@/app/components/xl";
import { Input } from "@/components/ui/input";
import type { ShortLine, ShortProduct } from "@/lib/lost-sales/shortage-report";
import { dayText, moneyText, quantityText } from "@/lib/lost-sales/shortage-text";

const right = `${XL.td} text-right!`;

function Searchable({ label, children }: { label: string; children: (query: string) => React.ReactNode }) {
  const [query, setQuery] = useState("");
  return (
    <div className="-mx-5 -mb-5">
      <div className="px-5 pb-3"><Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={label} aria-label={label} className="h-8 max-w-72 text-xs" /></div>
      {children(query.trim().toLowerCase())}
    </div>
  );
}
const none = <p className="px-5 pb-5 text-xs text-[#5E6B63]">Nothing matches.</p>;

export function ProductsTable({ products, currency, total }: { products: ShortProduct[]; currency: string; total: number }) {
  return (
    <Searchable label="Find a product">
      {(q) => {
        const rows = products.filter((p) => !q || `${p.product} ${p.sapItemCode ?? ""}`.toLowerCase().includes(q));
        return rows.length === 0 ? none : (
          <PagedRowsTable
            key={q}
            noun="products"
            minWidth={820}
            colgroup={<colgroup><col style={{ width: "32%" }} /><col /><col /><col /><col /><col /></colgroup>}
            head={<tr>{["Product", "Asked for", "Not supplied", "Orders short", "Lost", "Share of loss"].map((h) => <th key={h} scope="col" className={XL.th}>{h}</th>)}</tr>}
            rows={rows.map((p) => (
              <tr key={p.key} className={XL.row}>
                <th scope="row" className={`${XL.tdLeft} font-semibold`}>{p.product}</th>
                <td className={right}>{quantityText(p.ordered, p.unit)}</td>
                <td className={right}>{quantityText(p.short, p.unit)}</td>
                <td className={XL.td}>{p.ordersShort} of {p.orders}</td>
                <td className={`${right} font-semibold`}>{p.lost === 0 ? "No price" : moneyText(currency, p.lost)}</td>
                <td className={right}>{p.share}%</td>
              </tr>
            ))}
            footer={q ? undefined : <tr className="bg-[#F3F6F3] font-bold"><td className={XL.tdLeft} colSpan={4}>Total of {products.length} products</td><td className={right}>{moneyText(currency, total)}</td><td className={right}>100%</td></tr>}
          />
        );
      }}
    </Searchable>
  );
}

export function LinesTable({ lines, currency }: { lines: ShortLine[]; currency: string }) {
  return (
    <Searchable label="Find an order, customer or product">
      {(q) => {
        const rows = lines.filter((l) => !q || `${l.reference} ${l.customer} ${l.product} ${l.sapItemCode ?? ""}`.toLowerCase().includes(q));
        return rows.length === 0 ? none : (
          <PagedRowsTable
            key={q}
            noun="order lines"
            minWidth={920}
            colgroup={<colgroup><col style={{ width: "11%" }} /><col style={{ width: "18%" }} /><col style={{ width: "23%" }} /><col style={{ width: "23%" }} /><col /><col /><col /></colgroup>}
            head={<tr>{["Order date", "Order", "Customer", "Product", "Asked for", "Not supplied", "Lost"].map((h) => <th key={h} scope="col" className={XL.th}>{h}</th>)}</tr>}
            rows={rows.map((l, i) => (
              <tr key={`${l.orderId}-${l.product}-${i}`} className={XL.row}>
                <td className={XL.td}>{dayText(l.day)}</td>
                <td className={XL.tdLeft}><Link href={`/orders/${l.orderId}`} className="font-semibold text-[#173D2E] hover:underline">{l.reference}</Link></td>
                <td className={XL.tdLeft}>{l.customer}</td>
                <td className={`${XL.tdLeft} font-semibold`}>{l.product}</td>
                <td className={right}>{quantityText(l.ordered, l.unit)}</td>
                <td className={right}>{quantityText(l.short, l.unit)}</td>
                <td className={`${right} font-semibold`}>{l.lost === null ? "No price" : moneyText(currency, l.lost)}</td>
              </tr>
            ))}
          />
        );
      }}
    </Searchable>
  );
}
