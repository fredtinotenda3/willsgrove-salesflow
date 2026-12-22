"use client";

import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { api } from "./api";

export type PickedProduct = { id: string; code: string; name: string; unit: string | null };

/** Type two letters, pick a product. Searches active products by name or SAP code. */
export function ProductPicker({ value, onChange, label = "Product", autoFocus = false }: { value: PickedProduct | null; onChange: (p: PickedProduct | null) => void; label?: string; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const [result, setResult] = useState<{ q: string; hits: PickedProduct[] }>({ q: "", hits: [] });
  const term = q.trim();
  const searching = term.length >= 2 && result.q !== term;
  const hits = result.q === term ? result.hits : [];
  const searched = term.length >= 2 && result.q === term;

  useEffect(() => {
    if (term.length < 2) return;
    let live = true;
    const t = setTimeout(async () => {
      const r = await api<{ products?: PickedProduct[] }>(`/api/prices/products?q=${encodeURIComponent(term)}`, "GET");
      if (live) setResult({ q: term, hits: r.ok ? (r.data.products ?? []) : [] });
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [term]);

  if (value) {
    return (
      <div className="space-y-1">
        <span className="text-xs font-medium text-gray-600">{label}</span>
        <div className="flex items-center justify-between gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
          <span className="min-w-0 truncate"><span className="font-medium text-[#17251E]">{value.name}</span> <span className="text-xs text-gray-500">{value.code}{value.unit ? ` · ${value.unit}` : ""}</span></span>
          <button type="button" onClick={() => onChange(null)} className="shrink-0 text-gray-500 hover:text-gray-700" aria-label="Choose a different product"><X size={14} /></button>
        </div>
      </div>
    );
  }
  return (
    <div className="relative space-y-1">
      <label className="text-xs font-medium text-gray-600" htmlFor="product-picker">{label}</label>
      <div className="relative">
        <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
        <input id="product-picker" autoFocus={autoFocus} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or code" autoComplete="off" className="h-9 w-full rounded-md border border-gray-200 pl-8 pr-3 text-sm" />
      </div>
      {q.trim().length >= 2 ? (
        <ul className="max-h-56 overflow-auto rounded-md border border-gray-200 bg-white text-sm shadow-sm" role="listbox" aria-label="Matching products">
          {searching ? <li className="px-3 py-2 text-xs text-gray-500">Searching…</li> : null}
          {searched && hits.length === 0 ? <li className="px-3 py-2 text-xs text-gray-500">No product found.</li> : null}
          {hits.map((p) => (
            <li key={p.id} role="option" aria-selected={false}>
              <button type="button" className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-gray-50" onClick={() => { onChange(p); setQ(""); }}>
                <span className="truncate">{p.name}</span>
                <span className="shrink-0 text-xs text-gray-500">{p.code}{p.unit ? ` · ${p.unit}` : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
