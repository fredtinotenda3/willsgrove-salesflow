"use client";

import { askConfirm, askText } from "@/lib/ui/ask-store";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, BookmarkPlus, CalendarDays, FileDown, FileText, Loader2, Save, Search, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { CatalogueItem, DraftView } from "@/lib/portal/ordering";
import type { FrequentProduct } from "@/lib/portal/lists";
import { PendingLines } from "./pending-lines";
import { portalDate, portalMoney } from "@/lib/portal/format";
import { ProductPicture } from "@/components/product-picture";
import { productRowStyle } from "@/lib/ui/product-tint";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

type Line = { productId: string; name: string; description: string | null; unit: string; productUnit: string; quantity: string; customerPrice: string | null; price: string | null; orderable: boolean; toFix: boolean };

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

  // The matches open under the last row: bring them into view once, when they arrive.
  useEffect(() => {
    if (results.length > 0) document.getElementById("product-results")?.scrollIntoView({ block: "nearest" });
  }, [results]);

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
    setLines((prev) => (prev.some((l) => l.productId === item.id) ? prev : [...prev, { productId: item.id, name: item.name, description: null, unit: item.unit, productUnit: item.unit, quantity, customerPrice: null, price: item.price, orderable: true, toFix: false }]));
    setTerm("");
    setResults([]);
    setDirty(true);
    setReviewing(false);
    if (focus) requestAnimationFrame(() => qtyRefs.current.get(item.id)?.focus());
  }

  // Each problem names the cell to correct, so pressing it goes there.
  const problems = useMemo(() => {
    const out: { text: string; field: string }[] = [];
    if (!po.trim()) out.push({ text: "PO number", field: "po" });
    if (!date) out.push({ text: "Delivery date", field: "date" });
    if (!address.trim()) out.push({ text: "Delivery address", field: "address" });
    if (draft.pending.length > 0) out.push({ text: `${draft.pending.length} line${draft.pending.length === 1 ? "" : "s"} from your file`, field: "pending" });
    if (lines.length === 0) out.push({ text: "Products", field: "product-search" });
    lines.forEach((l, i) => {
      const w = written(l);
      if (!l.orderable) out.push({ text: `Line ${i + 1}: no longer sold, remove it`, field: `qty-${l.productId}` });
      else if (!QTY.test(l.quantity.trim()) || Number(l.quantity) <= 0) out.push({ text: `Line ${i + 1}: quantity`, field: `qty-${l.productId}` });
      else if (!UNIT.test(l.unit.trim())) out.push({ text: `Line ${i + 1}: unit`, field: `unit-${l.productId}` });
      else if (w !== null && !(PRICE.test(w) && Number(w) > 0)) out.push({ text: `Line ${i + 1}: price must be a number`, field: `price-${l.productId}` });
    });
    return out;
  }, [lines, po, date, address, draft.pending.length]);

  function goTo(field: string) {
    const el = document.getElementById(field);
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  }

  const ready = problems.length === 0;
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
      toast.success(`Order ${body.reference} submitted. Willsgrove will accept it before anything is packed.`);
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
    const name = await askText({ title: "Save these products as a list", description: "Order from it again with one click.", confirmLabel: "Save list", input: { label: "List name", placeholder: "Monday order", maxLength: 80 } });
    if (!name || !name.trim()) return;
    setBusy("save");
    try {
      if (!(await save())) return;
      const send = (replace: boolean) => fetch("/api/portal/lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draftId: draft.id, name, replace }) });
      let res = await send(false);
      if (res.status === 409 && (await askConfirm({ title: `You already have a list called "${name}"`, description: "Replace its products with these?", confirmLabel: "Replace" }))) res = await send(true);
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (res.ok && body?.success) toast.success(`Saved as the list "${name.trim()}".`);
      else if (res.status !== 409) toast.error(body?.message ?? "Could not save the list.");
    } catch {
      toast.error("Something went wrong. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  const label = "block text-xs font-semibold text-[#3D4A42]";
  const field = "mt-0.5 block h-8 w-full rounded-md border border-[#CBD5CC] bg-white px-2.5 text-sm font-normal text-[#17251E] outline-none focus:border-[#1F7A4D] focus:ring-2 focus:ring-[#1F7A4D]/20";
  const cell = "h-full w-full bg-transparent px-1.5 text-[13px] outline-none focus:bg-white focus:ring-2 focus:ring-inset focus:ring-[#1F7A4D]";
  const th = "sticky top-[5.125rem] z-10 border px-1.5 py-1 text-left text-[11px] font-bold sm:top-[2.9375rem]";
  const td = "h-[2.125rem] border border-[#DDE3DD] p-0";
  const tool = "flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm font-semibold text-[#3D4A42] hover:bg-[#F1F5F1] disabled:opacity-50 sm:px-2.5";
  const star = (
    <span aria-hidden className="text-red-700">
      *
    </span>
  );
  const marked = lines.map((l, i) => (l.toFix ? i + 1 : 0)).filter(Boolean);

  return (
    <div className="mt-2 space-y-2.5">
      {draft.corrects ? (
        <section aria-labelledby="corrects" className="flex gap-3 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden />
          <div>
            <h2 id="corrects" className="font-bold">Correct this order and send it again</h2>
            {draft.corrects.reason ? <p>Willsgrove wrote: {draft.corrects.reason}</p> : null}
            {marked.length > 0 ? (
              <p>
                Look at{" "}
                {marked.map((n, i) => (
                  <span key={n}>
                    {i > 0 ? ", " : ""}
                    <button type="button" onClick={() => goTo(`qty-${lines[n - 1]!.productId}`)} className="font-semibold underline underline-offset-2">
                      line {n}
                    </button>
                  </span>
                ))}
                .
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      <section aria-labelledby="details" className="rounded-xl border border-[#DDE3DD] bg-white px-3 py-2.5">
        <h2 id="details" className="text-sm font-bold text-[#17251E]">
          Order details
        </h2>
        <div className="mt-2 grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-[10rem_10rem_minmax(0,1fr)_minmax(0,1fr)]">
          <label className={label}>
            Your PO number {star}
            <input id="po" required aria-required maxLength={100} value={po} onChange={(e) => change(setPo)(e.target.value)} className={field} />
          </label>
          <label className={label}>
            Delivery date {star}
            <input id="date" required aria-required type="date" min={today()} value={date} onChange={(e) => change(setDate)(e.target.value)} className={field} />
          </label>
          <label className={label}>
            Delivery address {star}
            <input id="address" required aria-required maxLength={500} value={address} onChange={(e) => change(setAddress)(e.target.value)} className={field} />
          </label>
          <label className={label}>
            Delivery instructions <span className="font-normal text-[#5E6B63]">(optional)</span>
            <input maxLength={1000} value={notes} onChange={(e) => change(setNotes)(e.target.value)} className={field} />
          </label>
        </div>
        {!date || (!address.trim() && draft.deliveryAddressSuggestion) ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {!date
              ? nextDays(3).map((d) => (
                  <button key={d.value} type="button" onClick={() => change(setDate)(d.value)} className="h-7 rounded-full bg-[#EEF5EF] px-3 text-xs font-semibold text-[#24543F] hover:bg-[#DDEBE0]">
                    {d.label}
                  </button>
                ))
              : null}
            {!address.trim() && draft.deliveryAddressSuggestion ? (
              <button type="button" onClick={() => change(setAddress)(draft.deliveryAddressSuggestion!)} className="min-h-7 rounded-lg bg-[#EEF5EF] px-3 text-left text-xs font-semibold text-[#24543F] hover:bg-[#DDEBE0]">
                Deliver to {draft.deliveryAddressSuggestion}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {draft.upload ? (
        <p className="flex flex-wrap items-center gap-1.5 text-sm text-[#3D4A42]">
          <FileText className="h-4 w-4" aria-hidden />
          Read from
          <a href={`/api/portal/documents/${draft.upload.documentId}`} className="font-semibold text-[#1F7A4D] hover:underline">
            {draft.upload.fileName}
          </a>
          . Check every line before you submit.
        </p>
      ) : null}
      {draft.pending.length > 0 ? (
        <div id="pending" tabIndex={-1}>
          <PendingLines
            draftId={draft.id}
            pending={draft.pending}
            beforeAction={async () => (dirty ? save() : true)}
            afterAction={() => {
              setDirty(false);
              router.refresh();
            }}
          />
        </div>
      ) : null}

      <section aria-labelledby="add" className="rounded-xl border border-[#DDE3DD] bg-white">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
          <h2 id="add" className="text-sm font-bold text-[#17251E]">
            Products {lines.length > 0 ? <span className="font-normal text-[#5E6B63]">({lines.length})</span> : null}
          </h2>
          {usual.length > 0 ? (
            <div role="group" aria-label="Your usual products" className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:thin]">
              {usual.map((f) => (
                <button
                  key={f.productId}
                  type="button"
                  onClick={() => add({ id: f.productId, name: f.name, unit: f.unit, price: f.price }, f.lastQuantity, false)}
                  aria-label={`Add ${f.lastQuantity} ${f.unit} of ${f.name}`}
                  className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-[#DDE3DD] pl-1 pr-3 text-xs font-semibold text-[#17251E] hover:border-[#1F7A4D] hover:bg-[#F6FAF7]"
                >
                  <ProductPicture name={f.name} size={18} className="rounded-full" />
                  {f.name}
                  <span className="text-[#1F7A4D]">+{f.lastQuantity}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <table data-roomy className="w-full table-fixed border-separate border-spacing-0 tabular-nums">
          <caption className="sr-only">Products on this order</caption>
          <colgroup>
            <col className="w-8" />
            <col className="hidden w-10 sm:table-column" />
            <col />
            <col className="hidden w-[24%] md:table-column" />
            <col className="w-14 sm:w-20" />
            <col className="w-12 sm:w-16" />
            <col className="w-[4.75rem] sm:w-28" />
            <col className="hidden w-28 sm:table-column" />
            <col className="w-8" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className={`${th} text-center`}>#</th>
              <th scope="col" className={`${th} hidden sm:table-cell`}><span className="sr-only">Picture</span></th>
              <th scope="col" className={th}>Product</th>
              <th scope="col" className={`${th} hidden md:table-cell`}>Name on your PO</th>
              <th scope="col" className={`${th} text-right`}>Qty</th>
              <th scope="col" className={th}>Unit</th>
              <th scope="col" className={`${th} text-right`}>Your price</th>
              <th scope="col" className={`${th} hidden text-right sm:table-cell`}>Total</th>
              <th scope="col" className={th}><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const set = (patch: Partial<Line>) => change(setLines)(lines.map((x, j) => (j === i ? { ...x, ...patch } : x)));
              const qty = l.quantity.trim();
              const goodQty = QTY.test(qty) && Number(qty) > 0;
              const badUnit = !UNIT.test(l.unit.trim());
              const w = written(l);
              const badPrice = w !== null && !(PRICE.test(w) && Number(w) > 0);
              const ours = ourPrice(l);
              const asks = needsConfirming(l);
              const price = linePrice(l);
              const next = (id: string) => (e: React.KeyboardEvent) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                goTo(id);
              };
              return (
                <tr key={l.productId} className={l.toFix ? "bg-amber-100" : undefined} style={l.toFix ? undefined : productRowStyle(l.name)}>
                  <td className={`${td} text-center text-xs font-semibold text-[#3D4A42]`}>{i + 1}</td>
                  <td className={`${td} hidden text-center sm:table-cell`}><ProductPicture name={l.name} size={18} className="rounded-md align-middle" /></td>
                  <td className={`${td} px-1.5 text-[13px] font-semibold leading-tight text-[#17251E]`}>
                    <span className="line-clamp-2 sm:line-clamp-1" title={l.name}>{l.name}</span>
                    {!l.orderable ? <span className="block text-xs text-red-800">No longer sold: remove it</span> : null}
                  </td>
                  <td className={`${td} hidden md:table-cell`}>
                    <input aria-label={`Name of line ${i + 1} on your PO`} value={l.description ?? ""} placeholder="Same" maxLength={500} onChange={(e) => set({ description: e.target.value || null })} className={cell} />
                  </td>
                  <td className={`${td} ${l.quantity !== "" && !goodQty ? "bg-red-50" : ""}`}>
                    <input
                      id={`qty-${l.productId}`}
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
                      onKeyDown={next("product-search")}
                      className={`${cell} text-right font-semibold`}
                    />
                  </td>
                  <td className={`${td} ${badUnit ? "bg-red-50" : ""}`} title={l.productUnit && !badUnit && l.unit.trim().toUpperCase() !== l.productUnit.toUpperCase() ? `We sell it per ${l.productUnit}` : undefined}>
                    <input id={`unit-${l.productId}`} aria-label={`Unit of ${l.name}`} aria-invalid={badUnit} value={l.unit} maxLength={20} placeholder="Unit" onChange={(e) => set({ unit: e.target.value.toUpperCase() })} onKeyDown={next(`price-${l.productId}`)} className={`${cell} uppercase`} />
                  </td>
                  <td className={`${td} ${badPrice ? "bg-red-50" : asks ? "bg-amber-200" : ""}`}>
                    <input
                      id={`price-${l.productId}`}
                      inputMode="decimal"
                      aria-label={`Your price for ${l.name}${asks ? ", Willsgrove will confirm it" : ""}`}
                      aria-invalid={badPrice}
                      value={l.customerPrice ?? ""}
                      placeholder={ours !== null ? Number(ours).toFixed(2) : pricesVisible ? "On request" : "Optional"}
                      onChange={(e) => set({ customerPrice: e.target.value })}
                      onKeyDown={next("product-search")}
                      className={`${cell} text-right placeholder:text-[#5E6B63] ${asks ? "font-bold text-amber-950" : ""}`}
                    />
                  </td>
                  <td className={`${td} hidden px-1.5 text-right text-[13px] font-semibold text-[#17251E] sm:table-cell`}>{price !== null && goodQty ? (Number(price) * Number(qty)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ""}</td>
                  <td className={td}>
                    <button type="button" aria-label={`Remove ${l.name}`} onClick={() => change(setLines)(lines.filter((_, j) => j !== i))} className="flex h-8 w-full items-center justify-center text-[#5E6B63] hover:bg-red-50 hover:text-red-800">
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </td>
                </tr>
              );
            })}
            <tr>
              <td className={`${td} bg-[#F3F6F3] text-center text-xs font-semibold text-[#5E6B63]`}>{lines.length + 1}</td>
              <td colSpan={2} className={`${td} relative !border-r-0`}>
                <label htmlFor="product-search" className="sr-only">Add a product</label>
                <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-[#1F7A4D]" aria-hidden />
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
                  placeholder="Type a product to add it"
                  className={`${cell} pl-8 placeholder:text-[#5E6B63]`}
                />
              </td>
              {/* Empty cells for the columns wider screens show. */}
              {["hidden md:table-cell", "hidden sm:table-cell", "", "", "hidden sm:table-cell", ""].map((c, i) => (
                <td key={i} className={`${td} !border-l-0 ${i < 5 ? "!border-r-0" : ""} ${c}`} />
              ))}
            </tr>
          </tbody>
        </table>

        {shown.length > 0 ? (
          <ul id="product-results" role="listbox" aria-label="Matching products" className="max-h-72 scroll-mb-24 overflow-y-auto border-t border-[#DDE3DD] bg-white">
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
                  className={`flex h-7 cursor-pointer items-center gap-2 px-2 text-[13px] sm:px-10 ${i === highlight ? "bg-[#E8F1EA]" : ""}`}
                >
                  <ProductPicture name={r.name} size={18} className="rounded-md" />
                  <span className="min-w-0 truncate font-semibold text-[#17251E]">{r.name}</span>
                  <span className="shrink-0 text-xs text-[#5E6B63]">{r.unit}</span>
                  {r.orderedBefore ? <span className="hidden shrink-0 text-xs font-semibold text-[#1F7A4D] sm:inline">Ordered before</span> : null}
                  <span className="ml-auto shrink-0 text-xs font-semibold tabular-nums">
                    {added ? <span className="text-[#1F7A4D]">On this order</span> : pricesVisible ? r.price === null ? <span className="text-amber-800">Write your price</span> : portalMoney(r.price, currency, 4) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : term.trim().length >= 2 && !searching ? (
          <p role="status" className="px-10 py-2 text-sm text-[#5E6B63]">
            Nothing matches &ldquo;{term.trim()}&rdquo;. Try one word, such as potato.
          </p>
        ) : lines.length === 0 ? (
          <div role="group" aria-label="Start with" className="flex flex-wrap gap-1.5 px-4 py-3">
            {BROWSE.map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => {
                  setTerm(b.replace(/(oes|s)$/, (e) => (e === "oes" ? "o" : "")));
                  searchRef.current?.focus();
                }}
                className="flex h-8 items-center gap-1.5 rounded-full border border-[#DDE3DD] pl-1 pr-3 text-xs font-semibold text-[#17251E] hover:border-[#1F7A4D] hover:bg-[#F6FAF7]"
              >
                <ProductPicture name={b} size={18} className="rounded-full" />
                {b}
              </button>
            ))}
          </div>
        ) : null}
      </section>

      {/* Always on screen, so a long order never has to be scrolled to its end to be sent. */}
      <section aria-label="Your order" className="sticky bottom-0 z-20 -mx-4 border-t border-[#C9D2C9] bg-white px-4 py-2 shadow-[0_-4px_12px_rgba(23,61,46,0.08)] sm:mx-0 sm:rounded-t-xl sm:border-x">
        {problems.length > 0 && (lines.length > 0 || dirty) ? (
          <p className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[#3D4A42]">
            <span className="font-semibold">Still needed:</span>
            {problems.slice(0, 4).map((p) => (
              <button key={p.field + p.text} type="button" onClick={() => goTo(p.field)} className="min-h-6 font-semibold text-[#A33B12] underline underline-offset-2">
                {p.text}
              </button>
            ))}
            {problems.length > 4 ? <span>and {problems.length - 4} more</span> : null}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-y-2 sm:gap-x-1">
          <p className="mr-auto text-sm text-[#5E6B63]">
            {total !== null && lines.length > 0 ? (
              <>
                <span className="text-lg font-bold tabular-nums text-[#17251E]">{portalMoney(total, currency)}</span> <span className="hidden sm:inline">estimate, before VAT</span>
              </>
            ) : (
              `${lines.length} product${lines.length === 1 ? "" : "s"}`
            )}
            {toConfirm > 0 ? <span className="ml-2 rounded bg-amber-200 px-1.5 py-0.5 text-xs font-semibold text-amber-950">{toConfirm} price{toConfirm === 1 ? "" : "s"} to confirm</span> : null}
          </p>
          <button type="button" disabled={busy !== null} onClick={() => run("save")} className={tool}>
            {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Save className="h-4 w-4" aria-hidden />}
            <span className="sr-only sm:not-sr-only">Save</span>
          </button>
          <button type="button" disabled={busy !== null || lines.length === 0} onClick={previewPdf} className={tool}>
            <FileDown className="h-4 w-4" aria-hidden />
            <span className="sr-only sm:not-sr-only">PDF</span>
          </button>
          <button type="button" disabled={busy !== null || lines.length === 0} onClick={saveAsList} className={tool} aria-label="Save as a list">
            <BookmarkPlus className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">Save as list</span>
          </button>
          <button
            type="button"
            aria-label="Delete this order"
            disabled={busy !== null}
            onClick={async () => {
              if (await askConfirm({ title: "Delete this unfinished order?", description: "This cannot be undone.", confirmLabel: "Delete order", destructive: true })) void run("delete");
            }}
            className={`${tool} text-red-800 hover:bg-red-50`}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </button>
          <button type="button" disabled={busy !== null || !ready} onClick={() => setReviewing(true)} className="h-9 w-full rounded-lg bg-[#173D2E] px-3 text-sm font-bold text-white hover:bg-[#1F4D3A] disabled:opacity-40 sm:w-auto">
            Review and submit
          </button>
        </div>
      </section>

      <Dialog open={reviewing} onOpenChange={(o) => (busy === null ? setReviewing(o) : null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-lg sm:max-w-lg">
          <DialogTitle className="text-xl font-bold text-[#17251E]">Send this order?</DialogTitle>
          <DialogDescription className="text-sm text-[#5E6B63]">Willsgrove accepts it, or tells you why not, before anything is packed.</DialogDescription>
          <dl className="grid grid-cols-2 gap-3 rounded-lg bg-[#F4F7F4] p-4 text-sm">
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
            {lines.map((l, i) => (
              <li key={l.productId} className="flex items-center gap-2 py-1 text-sm">
                <span className="w-6 shrink-0 text-right text-xs text-[#5E6B63]">{i + 1}</span>
                <ProductPicture name={l.name} size={18} className="rounded-md" />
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
            <button type="button" disabled={busy !== null} onClick={() => setReviewing(false)} className="min-h-9 flex-1 rounded-xl border border-[#CBD5CC] font-semibold text-[#3D4A42] hover:bg-[#F1F5F1]">
              Keep editing
            </button>
            <button type="button" disabled={busy !== null} onClick={() => run("submit")} className="flex min-h-9 flex-1 items-center justify-center gap-2 rounded-xl bg-[#173D2E] font-bold text-white hover:bg-[#1F4D3A] disabled:opacity-60">
              {busy === "submit" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
              Submit order
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
