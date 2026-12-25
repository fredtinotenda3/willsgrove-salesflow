"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BookmarkPlus, FileText, Loader2, Plus, Search, Send, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import type { CatalogueItem, DraftView } from "@/lib/portal/ordering";
import type { FrequentProduct } from "@/lib/portal/lists";
import { PendingLines } from "./pending-lines";
import { portalMoney } from "@/lib/portal/format";

type Line = { productId: string; name: string; unit: string; quantity: string; price: string | null; orderable: boolean };
type Saved = { success?: boolean; message?: string; orderId?: string; reference?: string };

const QTY = /^\d{1,6}(\.\d{1,4})?$/;

/**
 * Milestone 54 -- the portal order form. Type a product name, Enter picks the highlighted product and moves to its
 * quantity, Enter in a quantity goes back to the search box for the next line. Nothing is submitted until the
 * customer reviews the order and presses Submit; the server checks everything again.
 */
export function DraftEditor({ draft, pricesVisible, frequent = [] }: { draft: DraftView; pricesVisible: boolean; frequent?: FrequentProduct[] }) {
  const router = useRouter();
  const [lines, setLines] = useState<Line[]>(draft.lines);
  const [po, setPo] = useState(draft.customerPoReference ?? "");
  const [notes, setNotes] = useState(draft.deliveryInstructions ?? "");
  const [date, setDate] = useState(draft.requestedDeliveryDate ?? "");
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

  function add(item: CatalogueItem, quantity = "") {
    setLines((prev) => (prev.some((l) => l.productId === item.id) ? prev : [...prev, { productId: item.id, name: item.name, unit: item.unit, quantity, price: item.price, orderable: true }]));
    setTerm("");
    setResults([]);
    setDirty(true);
    setReviewing(false);
    requestAnimationFrame(() => qtyRefs.current.get(item.id)?.focus());
  }

  const problems = useMemo(() => {
    const out: string[] = [];
    if (draft.pending.length > 0) out.push(`${draft.pending.length} line(s) from your file still need your choice (above).`);
    if (lines.length === 0) out.push("Add at least one product.");
    lines.forEach((l, i) => {
      if (!l.orderable) out.push(`Line ${i + 1} (${l.name}) can no longer be ordered. Remove it.`);
      else if (!QTY.test(l.quantity.trim()) || Number(l.quantity) <= 0) out.push(`Line ${i + 1} (${l.name}): enter a quantity above zero.`);
    });
    return out;
  }, [lines, draft.pending.length]);

  const total = useMemo(() => {
    if (!pricesVisible) return null;
    let sum = 0;
    for (const l of lines) {
      if (l.price === null || !QTY.test(l.quantity.trim())) return null; // a missing price is never counted as zero
      sum += Number(l.price) * Number(l.quantity);
    }
    return sum.toFixed(2);
  }, [lines, pricesVisible]);

  async function save(): Promise<boolean> {
    const res = await fetch(`/api/portal/drafts/${draft.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerPoReference: po.trim() || null,
        deliveryInstructions: notes.trim() || null,
        requestedDeliveryDate: date || null,
        lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity.trim() })),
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

  const input = "mt-1 block w-full rounded-lg border border-[#D9DED7] bg-white px-3 py-2.5 font-normal";
  return (
    <div className="mt-5 space-y-5">
      {draft.upload ? (
        <p className="flex flex-wrap items-center gap-2 rounded-lg bg-white px-4 py-2 text-sm text-[#3D4A42] ring-1 ring-[#E1E7E2]">
          <FileText className="h-4 w-4" aria-hidden />
          Read from your file
          <a href={`/api/portal/documents/${draft.upload.documentId}`} className="font-semibold text-[#1F7A4D] hover:underline">
            {draft.upload.fileName}
          </a>
          — check every line before you submit.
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

      <section aria-labelledby="add" className="rounded-2xl border border-[#E1E7E2] bg-white p-5">
        <h2 id="add" className="font-bold text-[#17251E]">
          Products
        </h2>
        <div className="relative mt-3">
          <label htmlFor="product-search" className="sr-only">
            Search products
          </label>
          <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-[#5E6B63]" aria-hidden />
          <input
            id="product-search"
            ref={searchRef}
            role="combobox"
            aria-expanded={shown.length > 0}
            aria-controls="product-results"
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
              } else if (e.key === "Escape") setResults([]);
            }}
            placeholder="Type a product name, e.g. butternut"
            className="min-h-11 w-full rounded-lg border border-[#D9DED7] pl-9 pr-9"
          />
          {searching ? <Loader2 className="absolute right-3 top-3.5 h-4 w-4 animate-spin text-[#5E6B63]" aria-hidden /> : null}
          {shown.length > 0 ? (
            <ul id="product-results" role="listbox" className="absolute z-10 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-[#D9DED7] bg-white shadow-lg">
              {shown.map((r, i) => (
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
                  className={`flex cursor-pointer items-center gap-2 px-3 py-2 text-sm ${i === highlight ? "bg-[#E8F1EA]" : ""}`}
                >
                  <span className="font-semibold text-[#17251E]">{r.name}</span>
                  <span className="text-[#5E6B63]">per {r.unit}</span>
                  {pricesVisible ? <span className="ml-auto tabular-nums">{r.price === null ? "price on request" : portalMoney(r.price, currency, 4)}</span> : null}
                </li>
              ))}
            </ul>
          ) : term.trim().length >= 2 && !searching ? (
            <p className="mt-2 text-sm text-[#5E6B63]">No products match. Try another word.</p>
          ) : null}
        </div>

        {frequent.some((f) => !lines.some((l) => l.productId === f.productId)) ? (
          <div className="mt-3">
            <p className="text-xs font-semibold text-[#5E6B63]">You often order (adds your last quantity):</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {frequent
                .filter((f) => !lines.some((l) => l.productId === f.productId))
                .map((f) => (
                  <button
                    key={f.productId}
                    type="button"
                    onClick={() => add({ id: f.productId, name: f.name, unit: f.unit, price: f.price }, f.lastQuantity)}
                    className="flex min-h-9 items-center gap-1 rounded-full border border-[#D9DED7] bg-white px-3 text-sm text-[#17251E] hover:bg-[#E8F1EA]"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden />
                    {f.name} <span className="text-[#5E6B63]">{f.lastQuantity} {f.unit}</span>
                  </button>
                ))}
            </div>
          </div>
        ) : null}
        {lines.length === 0 ? (
          <p className="mt-4 text-sm text-[#5E6B63]">No products yet. Search above and press Enter to add one.</p>
        ) : (
          <table className="mt-4 w-full text-sm">
            <caption className="sr-only">Order lines</caption>
            <thead className="text-left text-xs uppercase tracking-wide text-[#5E6B63]">
              <tr>
                <th scope="col" className="py-2">Product</th>
                <th scope="col" className="py-2">Quantity</th>
                {pricesVisible ? <th scope="col" className="py-2 text-right">Value excl. VAT</th> : null}
                <th scope="col" className="py-2">
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF2EE]">
              {lines.map((l, i) => {
                const bad = l.quantity !== "" && !QTY.test(l.quantity.trim());
                return (
                  <tr key={l.productId}>
                    <td className="py-2 pr-3">
                      <span className="font-semibold text-[#17251E]">{l.name}</span>
                      {!l.orderable ? <span className="ml-2 rounded bg-red-50 px-1.5 py-0.5 text-xs font-semibold text-red-800">No longer available</span> : null}
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex items-center gap-2">
                        <input
                          ref={(el) => {
                            if (el) qtyRefs.current.set(l.productId, el);
                            else qtyRefs.current.delete(l.productId);
                          }}
                          inputMode="decimal"
                          aria-label={`Quantity of ${l.name} in ${l.unit}`}
                          aria-invalid={bad}
                          value={l.quantity}
                          onChange={(e) => change(setLines)(lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              searchRef.current?.focus();
                            }
                          }}
                          className={`min-h-10 w-28 rounded-lg border px-2 text-right tabular-nums ${bad ? "border-red-600" : "border-[#D9DED7]"}`}
                        />
                        <span className="text-[#5E6B63]">{l.unit}</span>
                      </div>
                    </td>
                    {pricesVisible ? (
                      <td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums">
                        {l.price === null ? "price on request" : QTY.test(l.quantity.trim()) ? portalMoney((Number(l.price) * Number(l.quantity)).toFixed(2), currency) : "—"}
                      </td>
                    ) : null}
                    <td className="py-2 text-right">
                      <button type="button" aria-label={`Remove ${l.name}`} onClick={() => change(setLines)(lines.filter((_, j) => j !== i))} className="rounded p-2 text-[#5E6B63] hover:bg-[#F1F5F1]">
                        <X className="h-4 w-4" aria-hidden />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {pricesVisible && lines.length > 0 ? (
          <p className="mt-3 text-right text-sm">
            {total === null ? (
              <span className="text-[#5E6B63]">Total shown once every line has a quantity and a price. Willsgrove confirms prices on the invoice.</span>
            ) : (
              <>
                Estimated total excl. VAT: <span className="font-semibold tabular-nums">{portalMoney(total, currency)}</span>
                <span className="block text-xs text-[#5E6B63]">Price list estimate, not an invoice.</span>
              </>
            )}
          </p>
        ) : null}
      </section>

      <section aria-labelledby="details" className="grid gap-4 rounded-2xl border border-[#E1E7E2] bg-white p-5 sm:grid-cols-2">
        <h2 id="details" className="font-bold text-[#17251E] sm:col-span-2">
          Order details
        </h2>
        <label className="block text-sm font-semibold text-[#17251E]">
          Your PO reference <span className="font-normal text-[#5E6B63]">(optional)</span>
          <input maxLength={100} value={po} onChange={(e) => change(setPo)(e.target.value)} className={input} />
        </label>
        <label className="block text-sm font-semibold text-[#17251E]">
          Delivery wanted on <span className="font-normal text-[#5E6B63]">(optional)</span>
          <input type="date" value={date} onChange={(e) => change(setDate)(e.target.value)} className={input} />
        </label>
        <label className="block text-sm font-semibold text-[#17251E] sm:col-span-2">
          Delivery instructions <span className="font-normal text-[#5E6B63]">(optional)</span>
          <textarea maxLength={1000} rows={3} value={notes} onChange={(e) => change(setNotes)(e.target.value)} className={input} />
        </label>
      </section>

      {reviewing ? (
        <section aria-labelledby="review" className="rounded-2xl border-2 border-[#173D2E] bg-white p-5">
          <h2 id="review" className="font-bold text-[#17251E]">
            Check and submit
          </h2>
          <p className="mt-1 text-sm text-[#3D4A42]">
            {lines.length} product{lines.length === 1 ? "" : "s"}
            {po.trim() ? `, PO ${po.trim()}` : ", no PO reference"}
            {date ? `, delivery wanted ${date}` : ""}. Willsgrove will accept the order, or tell you why not, before it is picked.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" disabled={busy !== null} onClick={() => run("submit")} className="flex min-h-11 items-center gap-2 rounded-lg bg-[#173D2E] px-4 font-semibold text-white disabled:opacity-60">
              {busy === "submit" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />}
              Submit order
            </button>
            <button type="button" disabled={busy !== null} onClick={() => setReviewing(false)} className="min-h-11 rounded-lg border border-[#D9DED7] px-4 font-semibold text-[#3D4A42]">
              Keep editing
            </button>
          </div>
        </section>
      ) : null}

      {problems.length > 0 && (lines.length > 0 || draft.pending.length > 0) ? (
        <ul role="status" className="list-disc rounded-lg bg-amber-50 py-2 pl-8 pr-3 text-sm text-amber-900">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {!reviewing ? (
          <button type="button" disabled={busy !== null || problems.length > 0} onClick={() => setReviewing(true)} className="min-h-11 rounded-lg bg-[#173D2E] px-4 font-semibold text-white disabled:opacity-50">
            Review order
          </button>
        ) : null}
        <button type="button" disabled={busy !== null} onClick={() => run("save")} className="flex min-h-11 items-center gap-2 rounded-lg border border-[#D9DED7] bg-white px-4 font-semibold text-[#3D4A42] disabled:opacity-60">
          {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          Save for later
        </button>
        <button
          type="button"
          disabled={busy !== null || lines.length === 0}
          onClick={async () => {
            const name = window.prompt("Name for this list (e.g. Monday order)");
            if (!name || !name.trim()) return;
            setBusy("save");
            try {
              if (!(await save())) return;
              const send = (replace: boolean) =>
                fetch("/api/portal/lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draftId: draft.id, name, replace }) });
              let res = await send(false);
              if (res.status === 409 && window.confirm(`You already have a list called "${name.trim()}". Replace its products with these?`)) res = await send(true);
              const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
              if (res.ok && body?.success) toast.success(`Saved as the list "${name.trim()}".`);
              else if (res.status !== 409) toast.error(body?.message ?? "Could not save the list.");
            } finally {
              setBusy(null);
            }
          }}
          className="flex min-h-11 items-center gap-2 rounded-lg border border-[#D9DED7] bg-white px-4 font-semibold text-[#3D4A42] disabled:opacity-60"
        >
          <BookmarkPlus className="h-4 w-4" aria-hidden />
          Save as a list
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => {
            if (window.confirm("Delete this unfinished order? This cannot be undone.")) void run("delete");
          }}
          className="ml-auto flex min-h-11 items-center gap-2 rounded-lg px-4 font-semibold text-red-800 hover:bg-red-50 disabled:opacity-60"
        >
          <Trash2 className="h-4 w-4" aria-hidden />
          Delete
        </button>
      </div>
    </div>
  );
}
