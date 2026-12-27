"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, BookmarkPlus, CalendarDays, Check, CircleDashed, FileDown, FileText, Loader2, Minus, Pencil, Plus, Save, Search, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { CatalogueItem, DraftView } from "@/lib/portal/ordering";
import type { FrequentProduct } from "@/lib/portal/lists";
import { PendingLines } from "./pending-lines";
import { portalDate, portalMoney } from "@/lib/portal/format";
import { ProductPicture } from "@/components/product-picture";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

type Line = { productId: string; name: string; description: string | null; unit: string; productUnit: string; quantity: string; customerPrice: string | null; price: string | null; orderable: boolean };

const UNIT = /^[A-Za-z][A-Za-z/. -]{0,19}$/;
const PRICE = /^\d{1,10}(\.\d{1,4})?$/;
const written = (l: Line) => (l.customerPrice && l.customerPrice.trim() ? l.customerPrice.trim() : null);
/** Our price is per the product's own unit, so it says nothing about a line ordered in another unit. */
const ourPrice = (l: Line) => (l.price !== null && (!l.productUnit || l.unit.trim().toUpperCase() === l.productUnit.toUpperCase()) ? l.price : null);
/** The price a line is valued at: the customer's own price if written, else our price-list price (if shown). */
const linePrice = (l: Line) => {
  const w = written(l);
  return w !== null ? (PRICE.test(w) && Number(w) > 0 ? w : null) : ourPrice(l);
};
/** A price the customer wrote that is not simply ours: Willsgrove must confirm it. */
const needsConfirming = (l: Line) => {
  const w = written(l);
  return w !== null && PRICE.test(w) && (ourPrice(l) === null || Number(w) !== Number(ourPrice(l)));
};
const BROWSE = ["Potatoes", "Tomatoes", "Onions", "Apples", "Bananas", "Butternut", "Lettuce", "Peppers", "Carrots", "Oranges"];
const NEXT_DAY = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
type Saved = { success?: boolean; message?: string; orderId?: string; reference?: string };

const QTY = /^\d{1,6}(\.\d{1,4})?$/;

/**
 * Milestone 54 -- the portal order form. Type a product name, Enter picks the highlighted product and moves to its
 * quantity, Enter in a quantity goes back to the search box for the next line. Nothing is submitted until the
 * customer reviews the order and presses Submit; the server checks everything again.
 */
/** Today in Harare, for the earliest delivery date the form offers. */
function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Harare", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** The next days, as one-tap choices for the delivery date. */
function nextDays(count: number): { value: string; label: string }[] {
  const start = new Date(`${today()}T00:00:00Z`).getTime();
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(start + (i + 1) * 86_400_000);
    return { value: d.toISOString().slice(0, 10), label: i === 0 ? "Tomorrow" : NEXT_DAY.format(d) };
  });
}

export function DraftEditor({ draft, pricesVisible, frequent = [] }: { draft: DraftView; pricesVisible: boolean; frequent?: FrequentProduct[] }) {
  const router = useRouter();
  const [lines, setLines] = useState<Line[]>(draft.lines);
  const [po, setPo] = useState(draft.customerPoReference ?? "");
  const [notes, setNotes] = useState(draft.deliveryInstructions ?? "");
  const [date, setDate] = useState(draft.requestedDeliveryDate ?? "");
  const [address, setAddress] = useState(draft.deliveryAddress ?? "");
  const [currency, setCurrency] = useState<string | null>(draft.currency);
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<CatalogueItem[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState<"save" | "submit" | "delete" | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [wording, setWording] = useState<string | null>(null); // the line whose PO wording is being edited
  const [pricing, setPricing] = useState<string[]>([]); // lines where the customer chose to write a price over ours
  // Results for a term under 2 characters are never shown (the effect does not fetch for those).
  const shown = term.trim().length >= 2 ? results : [];
  const searchRef = useRef<HTMLInputElement>(null);
  const qtyRefs = useRef(new Map<string, HTMLInputElement>());

  useEffect(() => {
    const t = term.trim();
    if (t.length < 2) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/portal/catalogue?q=${encodeURIComponent(t)}`, { signal: ctrl.signal });
        const body = (await res.json()) as { items?: CatalogueItem[]; currency?: string | null };
        setResults(body.items ?? []);
        if (body.currency) setCurrency(body.currency);
        setHighlight(0);
      } catch {
        /* aborted or offline: keep the last results */
      } finally {
        setSearching(false);
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [term]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function change<T>(set: (v: T) => void) {
    return (v: T) => {
      set(v);
      setDirty(true);
      setReviewing(false);
    };
  }

  function add(item: CatalogueItem, quantity = "", focus = true) {
    setLines((prev) => (prev.some((l) => l.productId === item.id) ? prev : [...prev, { productId: item.id, name: item.name, description: null, unit: item.unit, productUnit: item.unit, quantity, customerPrice: null, price: item.price, orderable: true }]));
    setTerm("");
    setResults([]);
    setDirty(true);
    setReviewing(false);
    if (focus) requestAnimationFrame(() => qtyRefs.current.get(item.id)?.focus());
  }

  const problems = useMemo(() => {
    const out: string[] = [];
    lines.forEach((l) => {
      if (!l.orderable) out.push(`${l.name} can no longer be ordered. Remove it.`);
      else if (!QTY.test(l.quantity.trim()) || Number(l.quantity) <= 0) out.push(`${l.name}: enter a quantity.`);
      else if (!UNIT.test(l.unit.trim())) out.push(`${l.name}: enter the unit (for example KG, PNT, EA).`);
      else if (written(l) !== null && !(PRICE.test(written(l)!) && Number(written(l)) > 0)) out.push(`${l.name}: your price must be a number above zero.`);
    });
    return out;
  }, [lines]);

  // The same required fields as a staff order.
  const steps: { label: string; done: boolean }[] = [
    { label: "PO number", done: po.trim() !== "" },
    { label: "Delivery date", done: date !== "" },
    { label: "Delivery address", done: address.trim() !== "" },
    ...(draft.pending.length > 0 ? [{ label: `Settle ${draft.pending.length} line${draft.pending.length === 1 ? "" : "s"} from your file`, done: false }] : []),
    { label: "Products and quantities", done: lines.length > 0 && problems.length === 0 },
  ];
  const ready = steps.every((s) => s.done);
  const toConfirm = lines.filter(needsConfirming).length;
  const usual = frequent.filter((f) => !lines.some((l) => l.productId === f.productId));

  const total = useMemo(() => {
    let sum = 0;
    for (const l of lines) {
      const price = linePrice(l);
      if (price === null || !QTY.test(l.quantity.trim())) return null; // a missing price is never counted as zero
      sum += Number(price) * Number(l.quantity);
    }
    return sum.toFixed(2);
  }, [lines]);

  async function save(): Promise<boolean> {
    const res = await fetch(`/api/portal/drafts/${draft.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerPoReference: po.trim() || null,
        deliveryInstructions: notes.trim() || null,
        requestedDeliveryDate: date || null,
        deliveryAddress: address.trim() || null,
        lines: lines.map((l) => ({
          productId: l.productId,
          quantity: l.quantity.trim(),
          unit: l.unit.trim().toUpperCase() || null,
          // The customer's own wording is kept only where it differs from the SAP name.
          description: l.description && l.description.trim() && l.description.trim() !== l.name ? l.description.trim() : null,
          customerPrice: l.customerPrice && l.customerPrice.trim() ? l.customerPrice.trim() : null,
        })),
      }),
    });
    const body = (await res.json().catch(() => null)) as Saved | null;
    if (!res.ok || !body?.success) {
      toast.error(body?.message ?? "Could not save the order.");
      return false;
    }
    setDirty(false);
    return true;
  }

  async function run(kind: "save" | "submit" | "delete") {
    setBusy(kind);
    try {
      if (kind === "delete") {
        const res = await fetch(`/api/portal/drafts/${draft.id}`, { method: "DELETE" });
        const body = (await res.json().catch(() => null)) as Saved | null;
        if (!res.ok || !body?.success) return void toast.error(body?.message ?? "Could not delete the order.");
        setDirty(false);
        router.replace("/portal");
        return;
      }
      if (!(await save())) return;
      if (kind === "save") return void toast.success("Saved. You can come back to it from Home.");
      const res = await fetch(`/api/portal/drafts/${draft.id}/submit`, { method: "POST" });
      const body = (await res.json().catch(() => null)) as Saved | null;
      if (!res.ok || !body?.success || !body.orderId) return void toast.error(body?.message ?? "Could not submit the order.");
      toast.success(`Order ${body.reference} submitted. Willsgrove will accept it before picking.`);
      router.replace(`/portal/orders/${body.orderId}`);
    } catch {
      toast.error("Something went wrong. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function previewPdf() {
    // Open the tab first (pop-up blockers allow it only straight from the click), then save and point it at the PDF.
    const tab = window.open("about:blank", "_blank");
    setBusy("save");
    try {
      if (!(await save())) return void tab?.close();
      if (tab) tab.location.href = `/api/portal/drafts/${draft.id}/pdf`;
      else window.open(`/api/portal/drafts/${draft.id}/pdf`, "_self");
    } catch {
      tab?.close();
      toast.error("Something went wrong. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function saveAsList() {
    const name = window.prompt("Name for this list (e.g. Monday order)");
    if (!name || !name.trim()) return;
    setBusy("save");
    try {
      if (!(await save())) return;
      const send = (replace: boolean) => fetch("/api/portal/lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draftId: draft.id, name, replace }) });
      let res = await send(false);
      if (res.status === 409 && window.confirm(`You already have a list called "${name.trim()}". Replace its products with these?`)) res = await send(true);
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (res.ok && body?.success) toast.success(`Saved as the list "${name.trim()}".`);
      else if (res.status !== 409) toast.error(body?.message ?? "Could not save the list.");
    } catch {
      toast.error("Something went wrong. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  const card = "rounded-3xl border border-[#E1E7E2] bg-white p-5 shadow-[0_1px_2px_rgba(23,61,46,0.04)] sm:p-6";
  const field = "mt-1.5 block min-h-12 w-full rounded-xl border border-[#CBD5CC] bg-white px-3.5 py-2.5 font-normal outline-none transition focus:border-[#1F7A4D] focus:ring-4 focus:ring-[#1F7A4D]/10";
  const small = "flex min-h-11 items-center gap-2 rounded-xl px-3 text-sm font-semibold text-[#3D4A42] hover:bg-[#F1F5F1] disabled:opacity-50";
  const star = (
    <span aria-hidden className="text-red-700">
      *
    </span>
  );

  return (
    <div className="mt-6 space-y-5 pb-24 lg:pb-0">
      <section aria-labelledby="details" className={card}>
        <h2 id="details" className="text-lg font-bold text-[#17251E]">
          Order details
        </h2>
        <div className="mt-4 grid gap-x-6 gap-y-5 md:grid-cols-2">
          <label className="block text-sm font-semibold text-[#17251E]">
            Your PO number {star}
            <input required aria-required maxLength={100} value={po} onChange={(e) => change(setPo)(e.target.value)} className={field} />
          </label>
          <div>
            <label className="block text-sm font-semibold text-[#17251E]">
              Delivery date {star}
              <input required aria-required type="date" min={today()} value={date} onChange={(e) => change(setDate)(e.target.value)} className={field} />
            </label>
            <div role="group" aria-label="Quick delivery dates" className="mt-2 flex flex-wrap gap-1.5">
              {nextDays(4).map((d) => (
                <button key={d.value} type="button" aria-pressed={date === d.value} onClick={() => change(setDate)(d.value)} className={`min-h-9 rounded-full px-3 text-xs font-semibold transition ${date === d.value ? "bg-[#173D2E] text-white" : "bg-[#EEF5EF] text-[#24543F] hover:bg-[#DDEBE0]"}`}>
                  {d.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="block text-sm font-semibold text-[#17251E]">
              Delivery address {star}
              <textarea required aria-required maxLength={500} rows={2} value={address} onChange={(e) => change(setAddress)(e.target.value)} className={field} />
            </label>
            {!address.trim() && draft.deliveryAddressSuggestion ? (
              <button type="button" onClick={() => change(setAddress)(draft.deliveryAddressSuggestion!)} className="mt-2 min-h-9 rounded-2xl bg-[#EEF5EF] px-3 py-1.5 text-left text-xs font-semibold text-[#24543F] hover:bg-[#DDEBE0]">
                Same as your last order: {draft.deliveryAddressSuggestion}
              </button>
            ) : null}
          </div>
          <label className="block text-sm font-semibold text-[#17251E]">
            Delivery instructions <span className="font-normal text-[#5E6B63]">(optional)</span>
            <textarea maxLength={1000} rows={2} value={notes} onChange={(e) => change(setNotes)(e.target.value)} className={field} />
          </label>
        </div>
      </section>

      {draft.upload ? (
        <p className="flex flex-wrap items-center gap-2 rounded-2xl bg-white px-5 py-3 text-sm text-[#3D4A42] ring-1 ring-[#E1E7E2]">
          <FileText className="h-4 w-4" aria-hidden />
          Read from your file
          <a href={`/api/portal/documents/${draft.upload.documentId}`} className="font-semibold text-[#1F7A4D] hover:underline">
            {draft.upload.fileName}
          </a>
          Check every line before you submit.
        </p>
      ) : null}
      {draft.pending.length > 0 ? (
        <PendingLines
          draftId={draft.id}
          pending={draft.pending}
          beforeAction={async () => (dirty ? save() : true)}
          afterAction={() => {
            setDirty(false);
            router.refresh();
          }}
        />
      ) : null}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <section aria-labelledby="add" className={`${card} min-w-0`}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="add" className="text-lg font-bold text-[#17251E]">
              Products
            </h2>
            {lines.length > 0 ? <p className="text-sm text-[#5E6B63]">{lines.length} on this order</p> : null}
          </div>

          <div className="relative mt-4">
            <label htmlFor="product-search" className="sr-only">
              Search products
            </label>
            <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-[#5E6B63]" aria-hidden />
            <input
              id="product-search"
              ref={searchRef}
              role="combobox"
              aria-expanded={shown.length > 0}
              aria-controls="product-results"
              aria-autocomplete="list"
              aria-activedescendant={shown[highlight] ? `opt-${shown[highlight].id}` : undefined}
              autoComplete="off"
              value={term}
              onChange={(e) => setTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setHighlight((h) => Math.min(h + 1, shown.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setHighlight((h) => Math.max(h - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (shown[highlight]) add(shown[highlight]);
                } else if (e.key === "Escape") setTerm("");
              }}
              placeholder="What do you need? Try butternut"
              className="min-h-14 w-full rounded-2xl border-2 border-[#CBD5CC] bg-[#F9FBF9] pl-12 pr-12 text-base outline-none transition placeholder:text-[#5E6B63] focus:border-[#1F7A4D] focus:bg-white focus:ring-4 focus:ring-[#1F7A4D]/10"
            />
            {searching ? (
              <Loader2 className="absolute right-4 top-1/2 h-5 w-5 -translate-y-1/2 animate-spin text-[#5E6B63]" aria-hidden />
            ) : term ? (
              <button
                type="button"
                aria-label="Clear the search"
                onClick={() => {
                  setTerm("");
                  searchRef.current?.focus();
                }}
                className="absolute right-2 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full text-[#5E6B63] hover:bg-[#EEF2EE]"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            ) : null}
          </div>

          {shown.length > 0 ? (
            <ul id="product-results" role="listbox" aria-label="Matching products" className="mt-3 grid max-h-[26rem] gap-1 overflow-y-auto rounded-2xl border border-[#E1E7E2] bg-[#F9FBF9] p-2">
              {shown.map((r, i) => {
                const added = lines.some((l) => l.productId === r.id);
                return (
                  <li
                    key={r.id}
                    id={`opt-${r.id}`}
                    role="option"
                    aria-selected={i === highlight}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      add(r);
                    }}
                    onMouseEnter={() => setHighlight(i)}
                    className={`flex cursor-pointer items-center gap-3 rounded-xl p-2 pr-3 transition ${i === highlight ? "bg-white shadow-sm ring-1 ring-[#1F7A4D]/40" : ""}`}
                  >
                    <ProductPicture name={r.name} size={48} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold leading-snug text-[#17251E]">{r.name}</span>
                      <span className="block text-xs text-[#5E6B63]">
                        {r.unit ? `Sold per ${r.unit}` : "You choose the unit"}
                        {r.orderedBefore ? <span className="font-semibold text-[#1F7A4D]"> · ordered before</span> : null}
                      </span>
                    </span>
                    {pricesVisible ? (
                      <span className="text-right text-sm tabular-nums">
                        {r.price === null ? <span className="text-xs font-semibold text-amber-800">Write your price</span> : <span className="font-semibold text-[#17251E]">{portalMoney(r.price, currency, 4)}</span>}
                      </span>
                    ) : null}
                    <span aria-hidden className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${added ? "bg-[#DDEBE0] text-[#173D2E]" : "bg-[#173D2E] text-white"}`}>
                      {added ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                    </span>
                    {added ? <span className="sr-only">Already on this order</span> : null}
                  </li>
                );
              })}
            </ul>
          ) : term.trim().length >= 2 && !searching ? (
            <p role="status" className="mt-3 text-sm text-[#5E6B63]">
              Nothing matches &ldquo;{term.trim()}&rdquo;. Try one word, such as potato.
            </p>
          ) : usual.length > 0 ? (
            <div className="mt-5">
              <h3 className="text-sm font-semibold text-[#17251E]">Your usual products</h3>
              <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {usual.slice(0, 6).map((f) => (
                  <li key={f.productId}>
                    <button
                      type="button"
                      onClick={() => add({ id: f.productId, name: f.name, unit: f.unit, price: f.price }, f.lastQuantity, false)}
                      aria-label={`Add ${f.lastQuantity} ${f.unit} of ${f.name}`}
                      className="group flex h-full w-full items-center gap-2.5 rounded-2xl border border-[#E1E7E2] p-2 pr-3 text-left transition hover:border-[#1F7A4D]/50 hover:bg-[#F6FAF7]"
                    >
                      <ProductPicture name={f.name} size={44} />
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 text-xs font-semibold leading-snug text-[#17251E]">{f.name}</span>
                        <span className="mt-0.5 flex items-center gap-1 text-xs font-semibold text-[#1F7A4D]">
                          <Plus className="h-3 w-3" aria-hidden />
                          {f.lastQuantity} {f.unit}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : lines.length === 0 ? (
            <div role="group" aria-label="Start with" className="mt-4 flex flex-wrap gap-2">
              {BROWSE.map((b) => (
                <button
                  key={b}
                  type="button"
                  onClick={() => {
                    setTerm(b.replace(/(oes|s)$/, (e) => (e === "oes" ? "o" : "")));
                    searchRef.current?.focus();
                  }}
                  className="flex min-h-11 items-center gap-2 rounded-full border border-[#E1E7E2] py-1 pl-1.5 pr-4 text-sm font-semibold text-[#17251E] transition hover:border-[#1F7A4D]/50 hover:bg-[#F6FAF7]"
                >
                  <ProductPicture name={b} size={34} className="rounded-full" />
                  {b}
                </button>
              ))}
            </div>
          ) : null}

          {lines.length > 0 ? (
            <ul aria-label="Products on this order" className="mt-6 divide-y divide-[#E9EFEA] border-t border-[#E9EFEA]">
              {lines.map((l, i) => {
                const set = (patch: Partial<Line>) => change(setLines)(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
                const qty = l.quantity.trim();
                const goodQty = QTY.test(qty);
                const step = (by: number) => set({ quantity: String(Math.max(0, Math.round(((goodQty ? Number(qty) : 0) + by) * 10_000) / 10_000)) });
                const badUnit = !UNIT.test(l.unit.trim());
                const w = written(l);
                const badPrice = w !== null && !(PRICE.test(w) && Number(w) > 0);
                const ours = ourPrice(l);
                const asks = needsConfirming(l);
                const typing = ours === null || w !== null || pricing.includes(l.productId);
                const price = linePrice(l);
                return (
                  <li key={l.productId} className="grid grid-cols-[3.5rem_minmax(0,1fr)_2.5rem] gap-x-3 gap-y-3 py-4">
                    <ProductPicture name={l.name} size={56} />
                    <div className="min-w-0 self-center">
                      <p className="font-semibold leading-snug text-[#17251E]">{l.name}</p>
                      {wording === l.productId ? (
                        <label className="mt-1 block text-xs text-[#5E6B63]">
                          As written on your PO
                          <input
                            autoFocus
                            value={l.description ?? l.name}
                            maxLength={500}
                            onChange={(e) => set({ description: e.target.value })}
                            onBlur={() => setWording(null)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === "Escape") {
                                e.preventDefault();
                                setWording(null);
                              }
                            }}
                            className="mt-1 block min-h-10 w-full rounded-lg border border-[#CBD5CC] px-2.5 text-sm text-[#17251E]"
                          />
                        </label>
                      ) : (
                        <button type="button" onClick={() => setWording(l.productId)} className="mt-0.5 inline-flex items-center gap-1 text-left text-xs text-[#5E6B63] hover:text-[#1F7A4D] hover:underline">
                          {l.description && l.description.trim() && l.description.trim() !== l.name ? `On your PO: ${l.description.trim()}` : "Different name on your PO?"}
                          <Pencil className="h-3 w-3 shrink-0" aria-hidden />
                        </button>
                      )}
                      {!l.orderable ? <p className="mt-1 text-xs font-semibold text-red-800">No longer available. Remove it to go on.</p> : null}
                    </div>
                    <button type="button" aria-label={`Remove ${l.name}`} onClick={() => change(setLines)(lines.filter((_, j) => j !== i))} className="flex h-10 w-10 items-center justify-center rounded-full text-[#5E6B63] hover:bg-red-50 hover:text-red-800">
                      <X className="h-4 w-4" aria-hidden />
                    </button>

                    <div className="col-span-3 flex flex-wrap items-start gap-x-5 gap-y-3 sm:pl-[4.25rem]">
                      <div>
                        <div className={`flex h-11 items-center rounded-xl border bg-white ${l.quantity !== "" && (!goodQty || Number(qty) <= 0) ? "border-red-600" : "border-[#CBD5CC]"}`}>
                          <button type="button" aria-label={`Less ${l.name}`} disabled={!goodQty || Number(qty) <= 0} onClick={() => step(-1)} className="flex h-full w-10 items-center justify-center rounded-l-xl text-[#24543F] hover:bg-[#EEF5EF] disabled:opacity-30">
                            <Minus className="h-4 w-4" aria-hidden />
                          </button>
                          <input
                            ref={(el) => {
                              if (el) qtyRefs.current.set(l.productId, el);
                              else qtyRefs.current.delete(l.productId);
                            }}
                            inputMode="decimal"
                            aria-label={`Quantity of ${l.name}`}
                            aria-invalid={l.quantity !== "" && !goodQty}
                            placeholder="0"
                            value={l.quantity}
                            onChange={(e) => set({ quantity: e.target.value })}
                            onFocus={(e) => e.target.select()}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                searchRef.current?.focus();
                              }
                            }}
                            className="h-full w-16 bg-transparent text-center font-semibold tabular-nums outline-none focus:bg-[#F6FAF7]"
                          />
                          <button type="button" aria-label={`More ${l.name}`} onClick={() => step(1)} className="flex h-full w-10 items-center justify-center text-[#24543F] hover:bg-[#EEF5EF]">
                            <Plus className="h-4 w-4" aria-hidden />
                          </button>
                          <input
                            aria-label={`Unit of ${l.name}`}
                            aria-invalid={badUnit}
                            value={l.unit}
                            maxLength={20}
                            placeholder="Unit"
                            onChange={(e) => set({ unit: e.target.value.toUpperCase() })}
                            className={`h-full w-16 rounded-r-xl border-l text-center text-sm font-semibold uppercase outline-none focus:bg-[#F6FAF7] ${badUnit ? "border-red-600 bg-red-50" : "border-[#E1E7E2] text-[#3D4A42]"}`}
                          />
                        </div>
                        {l.productUnit && !badUnit && l.unit.trim().toUpperCase() !== l.productUnit.toUpperCase() ? <p className="mt-1 text-xs text-[#5E6B63]">We sell it per {l.productUnit}</p> : null}
                      </div>

                      {typing ? (
                        <div>
                          <label className={`flex h-11 items-center gap-2 rounded-xl border-2 px-3 text-sm ${badPrice ? "border-red-600" : asks ? "border-amber-400 bg-amber-50" : "border-dashed border-[#CBD5CC]"}`}>
                            <span className="font-semibold text-[#3D4A42]">Your price</span>
                            <input
                              inputMode="decimal"
                              aria-label={`Your price for ${l.name}`}
                              aria-invalid={badPrice}
                              value={l.customerPrice ?? ""}
                              placeholder="0.00"
                              onChange={(e) => set({ customerPrice: e.target.value })}
                              className="h-full w-16 bg-transparent text-right font-semibold tabular-nums outline-none"
                            />
                            {l.unit ? <span className="text-xs text-[#5E6B63]">/ {l.unit}</span> : null}
                          </label>
                          <p className={`mt-1 text-xs ${asks ? "font-semibold text-amber-900" : "text-[#5E6B63]"}`}>
                            {asks ? "Willsgrove will confirm this price" : pricesVisible && ours === null ? "Price on request, or write yours" : ours !== null ? `Our price is ${portalMoney(ours, currency, 4)}` : "Optional"}
                          </p>
                        </div>
                      ) : (
                        <div className="self-center text-sm">
                          <p className="font-semibold tabular-nums text-[#17251E]">
                            {portalMoney(ours, currency, 4)} <span className="font-normal text-[#5E6B63]">/ {l.unit}</span>
                          </p>
                          <button type="button" onClick={() => setPricing((p) => [...p, l.productId])} className="text-xs font-semibold text-[#1F7A4D] hover:underline">
                            Write your own price
                          </button>
                        </div>
                      )}

                      {price !== null && goodQty && Number(qty) > 0 ? <p className="ml-auto flex h-11 items-center font-bold tabular-nums text-[#17251E]">{portalMoney((Number(price) * Number(qty)).toFixed(2), currency)}</p> : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </section>

        <aside aria-label="Your order" className="overflow-hidden rounded-3xl bg-[#173D2E] text-white lg:sticky lg:top-24">
          <div className="p-5">
            <h2 className="text-lg font-bold">Your order</h2>
            {total !== null && lines.length > 0 ? (
              <>
                <p className="mt-3 text-3xl font-bold tabular-nums tracking-tight">{portalMoney(total, currency)}</p>
                <p className="mt-1 text-xs text-[#C5DACD]">Estimate, excluding VAT. Not an invoice.</p>
              </>
            ) : (
              <p className="mt-2 text-sm text-[#C5DACD]">{lines.length === 0 ? "Add products and they are totalled here." : "The total appears once every product has a quantity and a price. You can still send the order without prices."}</p>
            )}
            {toConfirm > 0 ? (
              <p className="mt-4 flex gap-2 rounded-xl bg-amber-300 px-3 py-2 text-xs font-semibold text-amber-950">
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                {toConfirm} price{toConfirm === 1 ? "" : "s"} you wrote {toConfirm === 1 ? "is" : "are"} for Willsgrove to confirm.
              </p>
            ) : null}
            <ul className="mt-4 space-y-2 border-t border-white/15 pt-4 text-sm">
              {steps.map((s) => (
                <li key={s.label} className={`flex items-center gap-2 ${s.done ? "text-[#C5DACD]" : "font-semibold"}`}>
                  {s.done ? <Check className="h-4 w-4 text-[#9BE0B4]" aria-hidden /> : <CircleDashed className="h-4 w-4" aria-hidden />}
                  {s.label}
                  <span className="sr-only">{s.done ? " (done)" : " (still needed)"}</span>
                </li>
              ))}
            </ul>
            {problems.length > 0 ? (
              <ul role="status" className="mt-3 space-y-1 text-xs text-[#FFE3A3]">
                {problems.slice(0, 4).map((p) => (
                  <li key={p}>{p}</li>
                ))}
                {problems.length > 4 ? <li>and {problems.length - 4} more</li> : null}
              </ul>
            ) : null}
            <button type="button" disabled={busy !== null || !ready} onClick={() => setReviewing(true)} className="mt-5 hidden min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-white font-bold text-[#173D2E] transition hover:bg-[#E8F1EA] disabled:bg-white/25 disabled:text-white/80 lg:flex">
              Review and submit
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1 bg-white p-2 ring-1 ring-inset ring-[#E1E7E2] lg:rounded-b-3xl">
            <button type="button" disabled={busy !== null} onClick={() => run("save")} className={small}>
              {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
              Save
            </button>
            <button type="button" disabled={busy !== null || lines.length === 0} onClick={previewPdf} className={small}>
              <FileDown className="h-4 w-4" aria-hidden />
              PDF
            </button>
            <button type="button" disabled={busy !== null || lines.length === 0} onClick={saveAsList} className={small}>
              <BookmarkPlus className="h-4 w-4" aria-hidden />
              Save as list
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => {
                if (window.confirm("Delete this unfinished order? This cannot be undone.")) void run("delete");
              }}
              className={`${small} text-red-800 hover:bg-red-50`}
            >
              <Trash2 className="h-4 w-4" aria-hidden />
              Delete
            </button>
          </div>
        </aside>
      </div>

      <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-3 border-t border-[#E1E7E2] bg-white px-4 py-3 shadow-[0_-4px_16px_rgba(23,61,46,0.08)] lg:hidden">
        <p className="min-w-0 flex-1 text-sm text-[#5E6B63]">
          {lines.length} product{lines.length === 1 ? "" : "s"}
          {total !== null && lines.length > 0 ? <span className="block text-lg font-bold tabular-nums text-[#17251E]">{portalMoney(total, currency)}</span> : null}
        </p>
        <button type="button" disabled={busy !== null || !ready} onClick={() => setReviewing(true)} className="min-h-12 rounded-xl bg-[#173D2E] px-5 font-bold text-white disabled:opacity-40">
          Review and submit
        </button>
      </div>

      <Dialog open={reviewing} onOpenChange={(o) => (busy === null ? setReviewing(o) : null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-3xl sm:max-w-lg">
          <DialogTitle className="text-xl font-bold text-[#17251E]">Send this order?</DialogTitle>
          <DialogDescription className="text-sm text-[#5E6B63]">Willsgrove accepts it, or tells you why not, before anything is packed.</DialogDescription>
          <dl className="grid grid-cols-2 gap-3 rounded-2xl bg-[#F4F7F4] p-4 text-sm">
            <div>
              <dt className="text-xs text-[#5E6B63]">Your PO</dt>
              <dd className="break-words font-semibold text-[#17251E]">{po.trim()}</dd>
            </div>
            <div>
              <dt className="flex items-center gap-1 text-xs text-[#5E6B63]">
                <CalendarDays className="h-3 w-3" aria-hidden />
                Delivery
              </dt>
              <dd className="font-semibold text-[#17251E]">{portalDate(date)}</dd>
            </div>
            <div className="col-span-2">
              <dt className="text-xs text-[#5E6B63]">To</dt>
              <dd className="font-semibold text-[#17251E]">{address.trim()}</dd>
            </div>
          </dl>
          <ul className="divide-y divide-[#E9EFEA]">
            {lines.map((l) => (
              <li key={l.productId} className="flex items-center gap-3 py-2 text-sm">
                <ProductPicture name={l.name} size={36} />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-[#17251E]">{l.name}</span>
                  <span className="text-xs text-[#5E6B63]">
                    {l.quantity} {l.unit}
                  </span>
                </span>
                {linePrice(l) !== null ? <span className={`rounded-lg px-2 py-1 tabular-nums ${needsConfirming(l) ? "bg-amber-100 font-semibold text-amber-950" : ""}`}>{portalMoney(linePrice(l), currency, 4)}</span> : <span className="text-xs text-[#5E6B63]">Price on request</span>}
              </li>
            ))}
          </ul>
          {toConfirm > 0 ? <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">The highlighted prices are yours. Willsgrove confirms them before accepting the order.</p> : null}
          {total !== null ? (
            <p className="flex items-baseline justify-between text-sm text-[#5E6B63]">
              Estimate, excluding VAT <span className="text-xl font-bold tabular-nums text-[#17251E]">{portalMoney(total, currency)}</span>
            </p>
          ) : null}
          <div className="flex gap-2">
            <button type="button" disabled={busy !== null} onClick={() => setReviewing(false)} className="min-h-12 flex-1 rounded-xl border border-[#CBD5CC] font-semibold text-[#3D4A42] hover:bg-[#F1F5F1]">
              Keep editing
            </button>
            <button type="button" disabled={busy !== null} onClick={() => run("submit")} className="flex min-h-12 flex-1 items-center justify-center gap-2 rounded-xl bg-[#173D2E] font-bold text-white hover:bg-[#1F4D3A] disabled:opacity-60">
              {busy === "submit" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
              Submit order
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
