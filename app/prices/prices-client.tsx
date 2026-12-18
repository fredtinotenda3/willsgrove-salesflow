"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { History, Link2, Loader2, Pencil, Plus, Search, Trash2, Unlink, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PaginationButtons } from "@/app/components/pagination";
import { api, money } from "./api";
import { ProductPicker, type PickedProduct } from "./product-picker";
import { ImportSheet } from "./import-sheet";
import { unitFromName } from "@/lib/pricing/sheet-match-core";

export type PriceListOption = { id: string; code: string; name: string; currencyCode: string; entries: number; customers: number };

type LinkInfo = { productId: string; name: string; code: string };
type SellingRow = { id: string | null; productId: string | null; code: string; name: string | null; unit: string | null; unitPrice: string | null; validFrom: string | null; validTo: string | null; state: "CURRENT" | "FUTURE" | "ENDED" | "NONE"; follows: LinkInfo | null; followers: number };
/** A row that can be linked or unlinked: it is a real product. */
type LinkTarget = { productId: string; code: string; name: string; unit: string | null; unitPrice: string | null; follows: LinkInfo | null };
type PricedSellingRow = SellingRow & { id: string; unitPrice: string; validFrom: string };
type SellingFilter = "products" | "current" | "ended" | "all";
type SellingPage = { rows: SellingRow[]; total: number; page: number; pageSize: number; currentCount: number };
type BuyingRow = { productId: string; code: string; name: string; unit: string | null; unitCost: string | null; costUnit: string | null; effectiveFrom: string | null; enteredBy: string | null; history: number; unitProblem: boolean };
type BuyingPage = { rows: BuyingRow[]; total: number; page: number; pageSize: number; withCost: number; products: number };
type HistoryRow = { id: string; unitCost: string; unit: string; effectiveFrom: string; source: string; note: string | null; enteredAt: string; enteredBy: string };

/** Units offered when a product has none. SAP unit codes are stored as typed, so the list is only a convenience. */
const UNIT_CHOICES = ["KG", "EA", "PNT", "BOX", "TRAY", "BAG", "BUNCH", "PKT", "POC", "NET", "SATCHET", "HEAD", "CTN", "G", "L"] as const;

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Harare" });
const label = "text-xs font-medium text-gray-600";
const field = "h-9 rounded-md border border-gray-200 bg-white px-3 text-sm";
const box = "overflow-hidden rounded-xl border border-[#E8EBE6] bg-white";
const th = "px-4 py-2.5 text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500";

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Fetches `url` (null = nothing to load) again whenever it or `version` changes; `loading` is derived, so no state is set synchronously in an effect. */
function useFetched<T>(url: string | null, version: number) {
  const [state, setState] = useState<{ url: string | null; version: number; data: T | null; error: string | null }>({ url: null, version: -1, data: null, error: null });
  useEffect(() => {
    if (!url) return;
    let live = true;
    api<T>(url, "GET").then((r) => {
      if (live) setState({ url, version, data: r.ok ? r.data : null, error: r.ok ? null : r.message });
    });
    return () => {
      live = false;
    };
  }, [url, version]);
  return { data: state.data, error: state.error, loading: url !== null && (state.url !== url || state.version !== version) };
}

function StatusPill({ state }: { state: SellingRow["state"] }) {
  const style = state === "CURRENT" ? "bg-emerald-50 text-emerald-700" : state === "FUTURE" ? "bg-blue-50 text-blue-700" : state === "NONE" ? "bg-amber-50 text-amber-700" : "bg-gray-100 text-gray-500";
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${style}`}>{state === "CURRENT" ? "Current" : state === "FUTURE" ? "Starts later" : state === "NONE" ? "No price yet" : "Ended"}</span>;
}

export function PricesClient({ lists, canEdit, initialTab = "selling", initialQuery = "" }: { lists: PriceListOption[]; canEdit: boolean; initialTab?: "selling" | "buying"; initialQuery?: string }) {
  const [tab, setTab] = useState<"selling" | "buying">(initialTab);
  const [importing, setImporting] = useState(false);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200">
        <nav className="flex gap-5" aria-label="Prices sections">
          <button type="button" onClick={() => setTab("selling")} aria-current={tab === "selling" ? "page" : undefined} className={`border-b-2 py-3 text-sm font-medium ${tab === "selling" ? "border-[#28583F] text-[#28583F]" : "border-transparent text-gray-400 hover:text-gray-700"}`}>Selling prices</button>
          {canEdit ? <button type="button" onClick={() => setTab("buying")} aria-current={tab === "buying" ? "page" : undefined} className={`border-b-2 py-3 text-sm font-medium ${tab === "buying" ? "border-[#28583F] text-[#28583F]" : "border-transparent text-gray-400 hover:text-gray-700"}`}>Buying costs</button> : null}
        </nav>
        {canEdit ? <Button size="sm" variant="outline" onClick={() => setImporting(true)}><Upload size={14} /> Import a price sheet</Button> : null}
      </div>
      {!canEdit ? <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">You can look prices up here. Changing prices needs the prices permission; ask an administrator.</p> : null}
      {tab === "selling" ? <SellingTab lists={lists} canEdit={canEdit} version={version} onChanged={refresh} initialQuery={initialTab === "selling" ? initialQuery : ""} /> : <BuyingTab canEdit={canEdit} version={version} onChanged={refresh} initialQuery={initialTab === "buying" ? initialQuery : ""} />}
      {importing ? <ImportSheet lists={lists} onClose={() => setImporting(false)} onApplied={refresh} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Selling prices
// ---------------------------------------------------------------------------

function SellingTab({ lists, canEdit, version, onChanged, initialQuery = "" }: { lists: PriceListOption[]; canEdit: boolean; version: number; onChanged: () => void; initialQuery?: string }) {
  const [listId, setListId] = useState(lists[0]?.id ?? "");
  const [q, setQ] = useState(initialQuery);
  const [filter, setFilter] = useState<SellingFilter>("products");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState<{ product: PickedProduct | null } | null>(null);
  const [editing, setEditing] = useState<PricedSellingRow | null>(null);
  const [ending, setEnding] = useState<PricedSellingRow | null>(null);
  const [removing, setRemoving] = useState<PricedSellingRow | null>(null);
  const [unitFor, setUnitFor] = useState<UnitTarget | null>(null);
  const [linking, setLinking] = useState<LinkTarget | null>(null);
  const [unlinking, setUnlinking] = useState<LinkTarget | null>(null);
  const dq = useDebounced(q);
  const list = lists.find((l) => l.id === listId);

  const { data, error, loading } = useFetched<SellingPage>(listId ? `/api/prices/selling?listId=${listId}&q=${encodeURIComponent(dq)}&filter=${filter}&page=${page}` : null, version);

  if (lists.length === 0)
    return (
      <div className={`${box} p-8 text-center text-sm text-gray-500`}>
        There is no price list yet. An administrator creates one under Admin → Price lists, or imports one from SAP.
      </div>
    );

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <section className={box}>
      <div className="flex flex-wrap items-end gap-3 border-b border-gray-100 px-5 py-4">
        <label className="space-y-1">
          <span className={label}>Price list</span>
          <select value={listId} onChange={(e) => { setListId(e.target.value); setPage(1); }} className={`${field} block min-w-56`} aria-label="Price list">
            {lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.code})</option>)}
          </select>
        </label>
        <label className="space-y-1">
          <span className={label}>Search</span>
          <span className="relative block">
            <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Product name or code" className={`${field} w-64 pl-8`} aria-label="Search products" />
          </span>
        </label>
        <label className="space-y-1">
          <span className={label}>Show</span>
          <select value={filter} onChange={(e) => { setFilter(e.target.value as typeof filter); setPage(1); }} className={`${field} block`} aria-label="Show prices">
            <option value="products">All products</option>
            <option value="current">Current prices only</option>
            <option value="ended">Ended prices</option>
            <option value="all">Everything</option>
          </select>
        </label>
        <div className="ml-auto flex items-center gap-4">
          <p className="text-xs text-gray-500">{data ? <><strong className="text-[#17251E]">{data.currentCount}</strong> current prices · {list?.customers ?? 0} customers use this list · {list?.currencyCode}</> : null}</p>
          {canEdit ? <Button size="sm" onClick={() => setAdding({ product: null })}><Plus size={14} /> Add price</Button> : null}
        </div>
      </div>
      {error ? <p role="alert" className="px-5 py-3 text-sm text-red-700">{error}</p> : null}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50"><tr><th className={th}>Product</th><th className={th}>Unit</th><th className={`${th} text-right`}>Price ({list?.currencyCode ?? "USD"})</th><th className={th}>From</th><th className={th}>Until</th><th className={th}>Status</th>{canEdit ? <th className={`${th} text-right`}>Actions</th> : null}</tr></thead>
          <tbody className="divide-y divide-gray-100">
            {data?.rows.map((r) => {
              const priced = r.id !== null && r.unitPrice !== null && r.validFrom !== null ? (r as PricedSellingRow) : null;
              return (
              <tr key={r.id ?? `p-${r.productId ?? r.code}`} className="hover:bg-gray-50/60">
                <td className="px-4 py-2.5">
                  <div className="font-medium text-[#17251E]">{r.name ?? r.code}</div>
                  <div className="text-xs text-gray-400">{r.code}</div>
                  {r.follows ? <div className="mt-1 inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800"><Link2 size={11} aria-hidden /> Same price as {r.follows.name} · {r.follows.code}</div> : null}
                  {r.followers > 0 ? <div className="mt-1 text-[11px] text-sky-800">{r.followers} other product{r.followers === 1 ? " uses" : "s use"} this price</div> : null}
                </td>
                <td className="px-4 py-2.5 text-gray-600"><UnitCell unit={r.unit} canEdit={canEdit && !!r.productId} onSet={() => r.productId && setUnitFor({ productId: r.productId, code: r.code, name: r.name ?? r.code, suggestion: r.name ? unitFromName(r.name) : null })} /></td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-[#17251E]">{r.unitPrice !== null ? money(r.unitPrice) : <span className="font-normal text-gray-400">—</span>}</td>
                <td className="px-4 py-2.5 tabular-nums text-gray-600">{r.validFrom ?? "—"}</td>
                <td className="px-4 py-2.5 tabular-nums text-gray-600">{r.validTo ?? "—"}</td>
                <td className="px-4 py-2.5"><StatusPill state={r.state} /></td>
                {canEdit ? (
                  <td className="px-4 py-2.5 text-right">
                    {r.follows && r.productId ? (
                      <Button size="sm" variant="ghost" onClick={() => setUnlinking({ productId: r.productId as string, code: r.code, name: r.name ?? r.code, unit: r.unit, unitPrice: r.unitPrice, follows: r.follows })} aria-label={`Remove the same-price link of ${r.name ?? r.code}`}><Unlink size={13} /> Remove link</Button>
                    ) : (
                    <div className="inline-flex items-center gap-1">
                    {priced ? (
                      <div className="inline-flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => setEditing(priced)} aria-label={`Change price of ${r.name ?? r.code}`}><Pencil size={13} /> Change</Button>
                        {r.state !== "ENDED" ? <Button size="sm" variant="ghost" onClick={() => setEnding(priced)} aria-label={`End price of ${r.name ?? r.code}`}>End</Button> : null}
                        <Button size="sm" variant="ghost" className="text-red-700 hover:text-red-800" onClick={() => setRemoving(priced)} aria-label={`Remove price of ${r.name ?? r.code}`}><Trash2 size={13} /></Button>
                      </div>
                    ) : r.productId ? (
                      <Button size="sm" variant="ghost" onClick={() => setAdding({ product: { id: r.productId as string, code: r.code, name: r.name ?? r.code, unit: r.unit } })} aria-label={`Add price for ${r.name ?? r.code}`}><Plus size={13} /> Add price</Button>
                    ) : null}
                    {r.productId && r.followers === 0 ? <Button size="sm" variant="ghost" onClick={() => setLinking({ productId: r.productId as string, code: r.code, name: r.name ?? r.code, unit: r.unit, unitPrice: r.unitPrice, follows: null })} aria-label={`Give ${r.name ?? r.code} the same price as another product`} title="Always sell at the same price as another product"><Link2 size={13} /> Same as…</Button> : null}
                    </div>
                    )}
                  </td>
                ) : null}
              </tr>
              );
            })}
            {data && data.rows.length === 0 && !loading ? <tr><td colSpan={canEdit ? 7 : 6} className="px-4 py-10 text-center text-sm text-gray-500">{dq ? "No product matches that search." : filter === "products" ? "There are no products yet. Import the SAP product list under Admin → Products." : filter === "current" ? "This list has no current prices yet. Use Add price or Import a price sheet." : "Nothing to show."}</td></tr> : null}
            {!data && loading ? <tr><td colSpan={7} className="px-4 py-10 text-center text-sm text-gray-400"><Loader2 size={16} className="mr-2 inline animate-spin" />Loading prices…</td></tr> : null}
          </tbody>
        </table>
      </div>
      {data ? <PaginationButtons info={{ page: data.page, pageSize: data.pageSize, totalItems: data.total, totalPages: pages }} onPage={setPage} noun={filter === "products" ? "products" : "prices"} disabled={loading} /> : null}
      {adding && list ? <AddSellingDialog list={list} start={adding.product} onClose={() => setAdding(null)} onDone={onChanged} /> : null}
      {editing ? <ChangeSellingDialog row={editing} onClose={() => setEditing(null)} onDone={onChanged} /> : null}
      {ending ? <EndSellingDialog row={ending} onClose={() => setEnding(null)} onDone={onChanged} /> : null}
      {removing ? <RemoveSellingDialog row={removing} onClose={() => setRemoving(null)} onDone={onChanged} /> : null}
      {unitFor ? <SetUnitDialog target={unitFor} onClose={() => setUnitFor(null)} onDone={onChanged} /> : null}
      {linking && list ? <LinkPriceDialog list={list} row={linking} onClose={() => setLinking(null)} onDone={onChanged} /> : null}
      {unlinking && list ? <UnlinkPriceDialog list={list} row={unlinking} onClose={() => setUnlinking(null)} onDone={onChanged} /> : null}
    </section>
  );
}

function LinkPriceDialog({ list, row, onClose, onDone }: { list: PriceListOption; row: LinkTarget; onClose: () => void; onDone: () => void }) {
  const [leader, setLeader] = useState<PickedProduct | null>(null);
  const { busy, error, submit } = useSubmit(onDone, onClose);
  const unitClash = !!leader && !!leader.unit && !!row.unit && leader.unit.toUpperCase() !== row.unit.toUpperCase();
  return (
    <Shell title={`Same price as…: ${row.name}`} description={`${row.name} will always sell at the price of the product you choose, on ${list.name}. When that price changes (by hand or from a price sheet), this one changes with it.`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (leader) void submit(() => api("/api/prices/links", "POST", { priceListId: list.id, productId: row.productId, leaderProductId: leader.id }), `${row.name} now has the same price as ${leader.name}`); }}>
        <ProductPicker value={leader} onChange={setLeader} label="Same price as" autoFocus />
        {row.unitPrice ? <p className="text-xs text-amber-800">Its own price here ({money(row.unitPrice)}{row.unit ? ` per ${row.unit}` : ""}) is replaced; the old price stays in the history.</p> : null}
        {unitClash ? <p className="text-xs text-red-700">{row.name} is sold per {row.unit} but {leader?.name} per {leader?.unit}. They cannot share one price.</p> : null}
        <Footer busy={busy} error={error} onClose={onClose} action="Link prices" disabled={!leader || leader.id === row.productId || unitClash} />
      </form>
    </Shell>
  );
}

function UnlinkPriceDialog({ list, row, onClose, onDone }: { list: PriceListOption; row: LinkTarget; onClose: () => void; onDone: () => void }) {
  const { busy, error, submit } = useSubmit(onDone, onClose);
  return (
    <Shell title={`Remove link: ${row.name}`} description={`${row.name} stops following ${row.follows?.name ?? "the other product"} on ${list.name}. It keeps ${row.unitPrice ? `its current price (${money(row.unitPrice)})` : "the prices it has now"} as its own, and from now on is priced separately.`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(() => api("/api/prices/links", "DELETE", { priceListId: list.id, productId: row.productId }), "Link removed"); }}>
        <Footer busy={busy} error={error} onClose={onClose} action="Remove link" />
      </form>
    </Shell>
  );
}

function Shell({ title, description, onClose, children }: { title: string; description?: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle>{description ? <DialogDescription>{description}</DialogDescription> : null}</DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function useSubmit(onDone: () => void, onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(call: () => Promise<{ ok: boolean; message: string }>, success: string) {
    setBusy(true);
    setError(null);
    const r = await call();
    setBusy(false);
    if (!r.ok) return setError(r.message);
    toast.success(success);
    onDone();
    onClose();
  }
  return { busy, error, submit };
}

function Footer({ busy, error, onClose, action, disabled, danger }: { busy: boolean; error: string | null; onClose: () => void; action: string; disabled?: boolean; danger?: boolean }) {
  return (
    <>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={busy || disabled} variant={danger ? "destructive" : "default"}>{busy ? <Loader2 size={14} className="animate-spin" /> : null}{action}</Button>
      </DialogFooter>
    </>
  );
}

function AddSellingDialog({ list, start, onClose, onDone }: { list: PriceListOption; start: PickedProduct | null; onClose: () => void; onDone: () => void }) {
  const [product, setProduct] = useState<PickedProduct | null>(start);
  const [price, setPrice] = useState("");
  const [from, setFrom] = useState(todayIso());
  const { busy, error, submit } = useSubmit(onDone, onClose);
  return (
    <Shell title="Add a price" description={`Adds a ${list.currencyCode} selling price to ${list.name}. It applies to new orders from the date below.`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (product) void submit(() => api("/api/prices/selling", "POST", { priceListId: list.id, productId: product.id, unitPrice: price, validFrom: from }), "Price added"); }}>
        <ProductPicker value={product} onChange={setProduct} autoFocus={!start} />
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1"><span className={label}>Price ({list.currencyCode}){product?.unit ? ` per ${product.unit}` : ""}</span><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required aria-label="Price" /></label>
          <label className="space-y-1"><span className={label}>Applies from</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required aria-label="Applies from" /></label>
        </div>
        <Footer busy={busy} error={error} onClose={onClose} action="Add price" disabled={!product || !price} />
      </form>
    </Shell>
  );
}

function ChangeSellingDialog({ row, onClose, onDone }: { row: PricedSellingRow; onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<"change" | "fix">("change");
  const [price, setPrice] = useState(row.unitPrice);
  const [from, setFrom] = useState(todayIso());
  const { busy, error, submit } = useSubmit(onDone, onClose);
  return (
    <Shell title={`Change price: ${row.name ?? row.code}`} description={`Now ${money(row.unitPrice)}${row.unit ? ` per ${row.unit}` : ""}, from ${row.validFrom}. Orders already made keep the price they were made with.`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(() => api(`/api/prices/selling/${row.id}`, "PATCH", { unitPrice: price, mode, ...(mode === "change" ? { from } : {}) }), "Price updated"); }}>
        <fieldset className="space-y-2">
          <legend className={label}>What happened?</legend>
          <label className="flex items-start gap-2 text-sm"><input type="radio" name="mode" checked={mode === "change"} onChange={() => setMode("change")} className="mt-1" /><span><strong>The price changed.</strong> The old price ends the day before and stays on record.</span></label>
          <label className="flex items-start gap-2 text-sm"><input type="radio" name="mode" checked={mode === "fix"} onChange={() => setMode("fix")} className="mt-1" /><span><strong>It was a typing mistake.</strong> Replace the price; the correction is recorded.</span></label>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1"><span className={label}>New price</span><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required aria-label="New price" /></label>
          {mode === "change" ? <label className="space-y-1"><span className={label}>New price from</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required aria-label="New price from" /></label> : null}
        </div>
        <Footer busy={busy} error={error} onClose={onClose} action="Save price" disabled={!price} />
      </form>
    </Shell>
  );
}

function EndSellingDialog({ row, onClose, onDone }: { row: PricedSellingRow; onClose: () => void; onDone: () => void }) {
  const [day, setDay] = useState(todayIso());
  const { busy, error, submit } = useSubmit(onDone, onClose);
  return (
    <Shell title={`Stop selling: ${row.name ?? row.code}`} description="After the last day this product has no price on this list, so it cannot be priced from the list on new orders until you add one." onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(() => api(`/api/prices/selling/${row.id}`, "POST", { lastDay: day }), "Price ended"); }}>
        <label className="space-y-1"><span className={label}>Last day of this price</span><Input type="date" value={day} onChange={(e) => setDay(e.target.value)} required aria-label="Last day" /></label>
        <Footer busy={busy} error={error} onClose={onClose} action="End price" />
      </form>
    </Shell>
  );
}

function RemoveSellingDialog({ row, onClose, onDone }: { row: PricedSellingRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const { busy, error, submit } = useSubmit(onDone, onClose);
  return (
    <Shell title={`Remove price: ${row.name ?? row.code}`} description="Use this only for a price entered by mistake. To stop selling a product, use End instead so the history stays. This cannot be undone; the removal is recorded." onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(() => api(`/api/prices/selling/${row.id}`, "DELETE", { reason }), "Price removed"); }}>
        <label className="space-y-1"><span className={label}>Why is it being removed?</span><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required aria-label="Reason" /></label>
        <Footer busy={busy} error={error} onClose={onClose} action="Remove price" disabled={reason.trim().length < 3} danger />
      </form>
    </Shell>
  );
}

// ---------------------------------------------------------------------------
// Buying costs
// ---------------------------------------------------------------------------

function BuyingTab({ canEdit, version, onChanged, initialQuery = "" }: { canEdit: boolean; version: number; onChanged: () => void; initialQuery?: string }) {
  const [q, setQ] = useState(initialQuery);
  const [filter, setFilter] = useState<"all" | "missing">("all");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState<{ product: PickedProduct | null } | null>(null);
  const [history, setHistory] = useState<BuyingRow | null>(null);
  const [unitFor, setUnitFor] = useState<UnitTarget | null>(null);
  const dq = useDebounced(q);

  const { data, error, loading } = useFetched<BuyingPage>(canEdit ? `/api/prices/buying?q=${encodeURIComponent(dq)}&filter=${filter}&page=${page}` : null, version);

  if (!canEdit) return null;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <section className={box}>
      <div className="flex flex-wrap items-end gap-3 border-b border-gray-100 px-5 py-4">
        <label className="space-y-1"><span className={label}>Search</span><span className="relative block"><Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" /><input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Product name or code" className={`${field} w-64 pl-8`} aria-label="Search costs" /></span></label>
        <label className="space-y-1"><span className={label}>Show</span><select value={filter} onChange={(e) => { setFilter(e.target.value as typeof filter); setPage(1); }} className={`${field} block`} aria-label="Show costs"><option value="all">All products</option><option value="missing">Sold before, no cost yet</option></select></label>
        <div className="ml-auto flex items-center gap-4">
          <p className="text-xs text-gray-500">{data ? <><strong className="text-[#17251E]">{data.withCost}</strong> of {data.products} products have a cost</> : null}</p>
          <Button size="sm" onClick={() => setAdding({ product: null })}><Plus size={14} /> Add cost</Button>
        </div>
      </div>
      <p className="border-b border-gray-100 bg-gray-50 px-5 py-2 text-xs text-gray-500">What Willsgrove pays, in USD per selling unit. A cost is never overwritten: a new cost is a newer dated entry, so past trips and margins keep the cost that applied then. Buying costs are visible only to people allowed to manage prices.</p>
      {error ? <p role="alert" className="px-5 py-3 text-sm text-red-700">{error}</p> : null}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-gray-50"><tr><th className={th}>Product</th><th className={th}>Unit</th><th className={`${th} text-right`}>Cost (USD)</th><th className={th}>Since</th><th className={th}>Entered by</th><th className={`${th} text-right`}>Actions</th></tr></thead>
          <tbody className="divide-y divide-gray-100">
            {data?.rows.map((r) => (
              <tr key={r.productId} className="hover:bg-gray-50/60">
                <td className="px-4 py-2.5"><div className="font-medium text-[#17251E]">{r.name}</div><div className="text-xs text-gray-400">{r.code}</div></td>
                <td className="px-4 py-2.5 text-gray-600"><UnitCell unit={r.unit} costUnit={r.costUnit} canEdit onSet={() => setUnitFor({ productId: r.productId, code: r.code, name: r.name, suggestion: r.costUnit ?? unitFromName(r.name) })} /></td>
                <td className="px-4 py-2.5 text-right font-semibold tabular-nums">{r.unitCost ? money(r.unitCost) : <span className="font-normal text-gray-400">cost not loaded</span>}</td>
                <td className="px-4 py-2.5 tabular-nums text-gray-600">{r.effectiveFrom ?? "—"}</td>
                <td className="px-4 py-2.5 text-gray-600">{r.enteredBy ?? "—"}</td>
                <td className="px-4 py-2.5 text-right">
                  <div className="inline-flex gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setAdding({ product: { id: r.productId, code: r.code, name: r.name, unit: r.unit } })} ><Pencil size={13} /> {r.unitCost ? "New cost" : "Add cost"}</Button>
                    {r.history > 0 ? <Button size="sm" variant="ghost" onClick={() => setHistory(r)} aria-label={`History of ${r.name}`}><History size={13} /> {r.history}</Button> : null}
                  </div>
                </td>
              </tr>
            ))}
            {data && data.rows.length === 0 && !loading ? <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-gray-500">{dq ? "No product matches that search." : "No costs yet. Use Add cost or Import a price sheet."}</td></tr> : null}
            {!data && loading ? <tr><td colSpan={6} className="px-4 py-10 text-center text-sm text-gray-400"><Loader2 size={16} className="mr-2 inline animate-spin" />Loading costs…</td></tr> : null}
          </tbody>
        </table>
      </div>
      {data ? <PaginationButtons info={{ page: data.page, pageSize: data.pageSize, totalItems: data.total, totalPages: pages }} onPage={setPage} noun="products" disabled={loading} /> : null}
      {adding ? <AddCostDialog start={adding.product} onClose={() => setAdding(null)} onDone={onChanged} /> : null}
      {history ? <HistoryDialog row={history} onClose={() => setHistory(null)} /> : null}
      {unitFor ? <SetUnitDialog target={unitFor} onClose={() => setUnitFor(null)} onDone={onChanged} /> : null}
    </section>
  );
}

type UnitTarget = { productId: string; code: string; name: string; suggestion: string | null };

/** The product's own unit, the same on both tabs. A product with none says so and, for people who may edit prices, offers to set it. */
function UnitCell({ unit, costUnit, canEdit, onSet }: { unit: string | null; costUnit?: string | null; canEdit: boolean; onSet: () => void }) {
  if (unit) return <>{unit}</>;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <span className="text-amber-700">no unit set{costUnit ? ` (cost is per ${costUnit})` : ""}</span>
      {canEdit ? <button type="button" onClick={onSet} className="text-xs font-semibold text-[#1F6B4A] underline underline-offset-2 hover:text-[#17251E]">Set unit</button> : null}
    </span>
  );
}

function SetUnitDialog({ target, onClose, onDone }: { target: UnitTarget; onClose: () => void; onDone: () => void }) {
  const [unit, setUnit] = useState<string>(target.suggestion && (UNIT_CHOICES as readonly string[]).includes(target.suggestion) ? target.suggestion : "");
  const { busy, error, submit } = useSubmit(onDone, onClose);
  return (
    <Shell title={`Set the unit: ${target.name}`} description={`${target.code} has no unit yet. Once set, selling prices, buying costs, orders and trips all use it.`} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(() => api("/api/prices/product-unit", "POST", { productId: target.productId, unit }), "Unit saved"); }}>
        <label className="block space-y-1">
          <span className={label}>Unit (required){target.suggestion ? ` · suggested: ${target.suggestion}` : ""}</span>
          <select value={unit} onChange={(e) => setUnit(e.target.value)} required aria-label="Unit" className={`${field} w-full`}>
            <option value="">Choose a unit…</option>
            {UNIT_CHOICES.map((u) => <option key={u} value={u}>{u}</option>)}
          </select>
        </label>
        <Footer busy={busy} error={error} onClose={onClose} action="Save unit" disabled={!unit} />
      </form>
    </Shell>
  );
}

function AddCostDialog({ start, onClose, onDone }: { start: PickedProduct | null; onClose: () => void; onDone: () => void }) {
  const [product, setProduct] = useState<PickedProduct | null>(start);
  const [cost, setCost] = useState("");
  const [from, setFrom] = useState(todayIso());
  const [note, setNote] = useState("");
  // Only used when the product has no unit: null = not chosen yet, so the suggestion read from the name is shown but never saved unseen.
  const [chosenUnit, setChosenUnit] = useState<string | null>(null);
  const { busy, error, submit } = useSubmit(onDone, onClose);
  const needsUnit = !!product && !product.unit;
  const suggested = product && !product.unit ? unitFromName(product.name) : null;
  const unit = needsUnit ? (chosenUnit ?? suggested ?? "") : "";
  return (
    <Shell title="Add a buying cost" description="Records what Willsgrove pays, from the date below. The previous cost stays on record." onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (product) void submit(() => api("/api/prices/buying", "POST", { productId: product.id, unitCost: cost, effectiveFrom: from, note: note || undefined, unit: needsUnit ? unit : undefined }), "Cost saved"); }}>
        <ProductPicker value={product} onChange={(p) => { setProduct(p); setChosenUnit(null); }} autoFocus={!start} />
        {needsUnit ? (
          <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 p-3">
            <p className="text-xs text-amber-900">This product has no selling unit yet. Choose the unit this cost is per. It is saved on the product as well, so orders, trips and reports all use it.{suggested ? ` Read from the name: ${suggested}.` : ""}</p>
            <label className="block space-y-1">
              <span className={label}>Unit (required)</span>
              <select value={unit} onChange={(e) => setChosenUnit(e.target.value)} required aria-label="Unit" className={`${field} w-full`}>
                <option value="">Choose a unit…</option>
                {UNIT_CHOICES.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </label>
          </div>
        ) : product ? (
          <p className="text-xs text-gray-500">Unit: {product.unit}. To change a product&rsquo;s unit, an administrator edits it under Admin &rarr; Products.</p>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1"><span className={label}>Cost (USD){product?.unit ? ` per ${product.unit}` : unit ? ` per ${unit}` : ""}</span><Input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} required aria-label="Cost" /></label>
          <label className="space-y-1"><span className={label}>Effective from</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required aria-label="Effective from" /></label>
        </div>
        <label className="space-y-1"><span className={label}>Note (optional)</span><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} aria-label="Note" /></label>
        <Footer busy={busy} error={error} onClose={onClose} action="Save cost" disabled={!product || !cost || (needsUnit && !unit)} />
      </form>
    </Shell>
  );
}

function HistoryDialog({ row, onClose }: { row: BuyingRow; onClose: () => void }) {
  const [page, setPage] = useState(1);
  const { data, error } = useFetched<{ history?: HistoryRow[] }>(`/api/prices/buying/${row.productId}`, 0);
  const rows = useMemo(() => (data ? (data.history ?? []) : null), [data]);
  const size = 10;
  const slice = useMemo(() => (rows ?? []).slice((page - 1) * size, page * size), [rows, page]);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>Cost history: {row.name}</DialogTitle><DialogDescription>Newest first. The cost in force on a date is the latest one effective on or before it.</DialogDescription></DialogHeader>
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        {rows === null && !error ? <p className="py-6 text-center text-sm text-gray-400">Loading…</p> : null}
        {rows ? (
          <div>
            <table className="w-full text-sm"><thead className="bg-gray-50"><tr><th className={th}>Effective from</th><th className={`${th} text-right`}>Cost (USD)</th><th className={th}>Unit</th><th className={th}>Entered by</th><th className={th}>Note</th></tr></thead>
              <tbody className="divide-y divide-gray-100">{slice.map((h) => <tr key={h.id}><td className="px-4 py-2 tabular-nums">{h.effectiveFrom}</td><td className="px-4 py-2 text-right font-semibold tabular-nums">{money(h.unitCost)}</td><td className="px-4 py-2">{h.unit}</td><td className="px-4 py-2 text-gray-600">{h.enteredBy}</td><td className="px-4 py-2 text-gray-500">{h.note ?? "—"}</td></tr>)}</tbody></table>
            <PaginationButtons info={{ page, pageSize: size, totalItems: rows.length, totalPages: Math.max(1, Math.ceil(rows.length / size)) }} onPage={setPage} noun="entries" />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
