"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, Search } from "lucide-react";
import { ProductPicture } from "@/components/product-picture";
import { producePicture } from "@/lib/insights/produce";
import { unitForProduct } from "@/lib/po-parse/units";
import type { InvoicingPreview } from "@/lib/invoice-first/send";

type Line = InvoicingPreview["lines"][number];
type Product = { id: string; itemName: string; sapItemCode: string; unitOfMeasure: string | null; category?: string | null };
const DECIMAL = /^\d{1,14}(\.\d{1,4})?$/;
const input = "h-8 w-full rounded-md border border-[#C3CCC4] bg-white px-2 text-xs text-[#17251E] outline-none focus:border-[#1F7A4D] focus:ring-2 focus:ring-[#1F7A4D]/25 disabled:bg-[#EEF1EE] disabled:text-[#5E6B63]";

/**
 * Milestone 74 -- correct a line without leaving "Do you agree with this total?". Products are suggested from the
 * Products page (same endpoint and ranking as New order), starting with what the line says now. Saving goes through the
 * normal line edit, so its rules, audit event and timeline entry are the same as on the order page.
 */
export function FixLine({ orderId, customerId, currency, line, onSaved, onCancel }: { orderId: string; customerId: string; currency: string; line: Line; onSaved: () => Promise<void>; onCancel: () => void }) {
  const full = line.edit === "full";
  const [term, setTerm] = useState(line.description);
  const [touched, setTouched] = useState(false);
  const [found, setFound] = useState<Product[] | null>(null);
  const [picked, setPicked] = useState<Product | null>(null);
  const [quantity, setQuantity] = useState(String(Number(line.quantity)));
  const [unit, setUnit] = useState(line.unit);
  const [price, setPrice] = useState(line.unitPrice === null ? "" : String(Number(line.unitPrice)));
  const [hint, setHint] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const priceSeq = useRef(0);

  useEffect(() => {
    const search = term.trim();
    if (!full || picked || !search) return;
    const ctrl = new AbortController();
    // The first look, with the line's own wording, is immediate; typing is debounced.
    const timer = setTimeout(async () => {
      const read = async (q: string) => {
        const res = await fetch(`/api/products?view=lookup&pageSize=20&search=${encodeURIComponent(q)}`, { cache: "no-store", signal: ctrl.signal });
        const body = (await res.json()) as { success?: boolean; products?: Product[] };
        if (!res.ok || !body.success) throw new Error("search failed");
        return body.products ?? [];
      };
      try {
        let rows = await read(search);
        // Before anything is typed, offer the same kind of product too (all tomatoes for a tomato line), so the right one
        // is usually one click away; a wording that names no known kind falls back to its first word.
        if (!touched) {
          const kind = /\/([a-z-]+)\.webp$/.exec(producePicture(search))?.[1]?.replace("-", " ") ?? "basket";
          const more = kind !== "basket" ? await read(kind) : rows.length === 0 ? await read(search.split(/\s+/)[0]!) : [];
          rows = [...rows, ...more.filter((m) => !rows.some((r) => r.id === m.id))];
        }
        setFound(rows);
        setError(null);
      } catch {
        if (!ctrl.signal.aborted) setError("The products could not be loaded. Type again to retry.");
      }
    }, touched ? 250 : 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [term, touched, picked, full]);

  async function pick(p: Product) {
    setPicked(p);
    setTerm(p.itemName);
    setUnit(unitForProduct(p) ?? unit);
    setHint(null);
    if (line.priceLocked) return;
    const mine = ++priceSeq.current;
    try {
      const res = await fetch("/api/price-lists/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ customerId, productIds: [p.id] }) });
      const body = (await res.json()) as { success?: boolean; currencyCode?: string | null; prices?: Record<string, { unitPrice: string }> };
      if (mine !== priceSeq.current) return;
      const ours = body.success && body.currencyCode === currency ? body.prices?.[p.id]?.unitPrice : undefined;
      if (ours) {
        setPrice(String(Number(ours)));
        setHint("Our price for this customer");
      } else setHint("No price on file: check this price");
    } catch {
      if (mine === priceSeq.current) setHint("Our price could not be loaded: check this price");
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const q = quantity.trim();
    const u = unit.trim().toUpperCase();
    const p = price.trim();
    if (full && (!DECIMAL.test(q) || Number(q) <= 0)) return setError("Quantity must be a number above zero.");
    if (full && !u) return setError("Enter the unit.");
    if (p !== "" && !DECIMAL.test(p)) return setError("Price must be a number.");
    const body: Record<string, unknown> = {};
    if (picked && picked.id !== line.productId) {
      body.productId = picked.id;
      body.sapItemCodeSnapshot = picked.sapItemCode;
    }
    if (full && Number(q) !== Number(line.quantity)) body.requestedQuantity = q;
    if (full && u !== line.unit.toUpperCase()) body.requestedUnitCode = u;
    if (!line.priceLocked && (p === "" ? line.unitPrice !== null : Number(p) !== Number(line.unitPrice ?? NaN))) body.customerUnitPrice = p || null;
    if (Object.keys(body).length === 0) return setError(touched && !picked ? "Choose a product from the list, or press Cancel." : "Nothing has changed.");
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/lines/${line.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, reason: "Corrected while checking the invoicing total" }) });
      const data = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
      if (!res.ok || !data.success) return setError(data.message ?? "The line was not saved.");
      await onSaved();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setSaving(false);
    }
  }

  const list = full && !picked && term.trim() ? found : null;
  return (
    <form onSubmit={save} className="space-y-2 bg-white px-3 py-2.5" aria-label={`Correct line ${line.lineNumber}`}>
      <div className="grid grid-cols-3 items-end gap-2 sm:grid-cols-[minmax(0,1fr)_5rem_5rem_6.5rem_auto]">
        <label className="col-span-3 text-[11px] font-semibold text-[#3D4A42] sm:col-span-1">
          Product, from the Products page
          <span className="relative mt-0.5 block">
            <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[#1F7A4D]" aria-hidden />
            <input autoFocus={full} disabled={!full} value={term} autoComplete="off" placeholder="SAP code or name" onFocus={(e) => e.target.select()} onChange={(e) => { setTerm(e.target.value); setTouched(true); setPicked(null); }} className={`${input} pl-7`} />
          </span>
        </label>
        <label className="text-[11px] font-semibold text-[#3D4A42]">Qty<input disabled={!full} inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} className={`${input} mt-0.5 text-right`} /></label>
        <label className="text-[11px] font-semibold text-[#3D4A42]">Unit<input disabled={!full} value={unit} maxLength={20} onChange={(e) => setUnit(e.target.value.toUpperCase())} className={`${input} mt-0.5`} /></label>
        <label className="text-[11px] font-semibold text-[#3D4A42]">Price ({currency})<input disabled={line.priceLocked} inputMode="decimal" value={price} onChange={(e) => { priceSeq.current++; setPrice(e.target.value); setHint(null); }} className={`${input} mt-0.5 text-right`} /></label>
        <span className="col-span-3 flex justify-end gap-1.5 sm:col-span-1">
          <button type="button" onClick={onCancel} disabled={saving} className="h-8 rounded-md border border-[#C9D2C9] px-2.5 text-xs font-semibold text-[#3D4A42] hover:bg-[#F1F5F1]">Cancel</button>
          <button type="submit" disabled={saving} className="inline-flex h-8 items-center gap-1 rounded-md bg-[#173D2E] px-3 text-xs font-semibold text-white hover:bg-[#24543F] disabled:opacity-60">{saving ? <Loader2 size={12} className="animate-spin" aria-hidden /> : null}Save</button>
        </span>
      </div>
      {error ? <p role="alert" className="text-xs font-semibold text-red-700">{error}</p> : hint ? <p role="status" className="text-xs font-semibold text-[#1F7A4D]">{hint}</p> : null}
      {line.priceLocked ? <p className="text-xs text-[#5E6B63]">This price was approved earlier, so it cannot be changed here.</p> : null}
      {list ? (
        list.length === 0 ? (
          <p role="status" className="text-xs text-[#5E6B63]">No product matches &ldquo;{term.trim()}&rdquo;. Try one word.</p>
        ) : (
          <ul aria-label="Products that match" className="max-h-40 overflow-y-auto rounded-md border border-[#DDE3DD]">
            {list.map((p) => (
              <li key={p.id} className="border-b border-[#EEF2EE] last:border-0">
                <button type="button" onClick={() => void pick(p)} className="flex w-full items-center gap-2 px-2 py-1 text-left text-xs hover:bg-[#E8F3EC] focus:bg-[#E8F3EC] focus:outline-none">
                  <ProductPicture name={p.itemName} size={18} className="rounded" />
                  <span className="min-w-0 flex-1 truncate font-semibold text-[#17251E]">{p.itemName}</span>
                  <span className="shrink-0 font-mono text-[11px] text-[#5E6B63]">{p.sapItemCode}</span>
                  <span className="w-10 shrink-0 text-[#5E6B63]">{unitForProduct(p) ?? ""}</span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </form>
  );
}
