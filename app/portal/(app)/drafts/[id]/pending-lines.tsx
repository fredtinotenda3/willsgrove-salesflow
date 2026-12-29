"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Loader2, Plus, X } from "lucide-react";
import { toast } from "sonner";
import type { CatalogueItem, PendingUploadLine } from "@/lib/portal/ordering";
import { UPLOAD_REASON_TEXT } from "@/lib/portal/upload-text";

const QTY = /^\d{1,6}(\.\d{1,4})?$/;

/**
 * Milestone 55 -- lines read from the customer's file that the matcher could not settle. Each needs the customer to
 * choose the product (a suggestion is never pre-applied) or leave the line out; the order cannot be submitted until
 * every line is settled.
 */
export function PendingLines({ draftId, pending, beforeAction, afterAction }: { draftId: string; pending: PendingUploadLine[]; beforeAction: () => Promise<boolean>; afterAction: () => void }) {
  return (
    <section aria-labelledby="pending" className="rounded-lg border-2 border-amber-300 bg-amber-50 px-4 py-3">
      <h2 id="pending" className="flex items-center gap-2 font-bold text-amber-950">
        <AlertTriangle className="h-5 w-5" aria-hidden />
        {pending.length} line{pending.length === 1 ? "" : "s"} from your file need{pending.length === 1 ? "s" : ""} your choice
      </h2>
      <p className="mt-1 text-sm text-amber-950">Choose the right product and check the quantity, or leave the line out. You can submit once every line is settled.</p>
      <ul className="mt-4 space-y-3">
        {pending.map((p) => (
          <PendingRow key={p.id} draftId={draftId} line={p} beforeAction={beforeAction} afterAction={afterAction} />
        ))}
      </ul>
    </section>
  );
}

function PendingRow({ draftId, line, beforeAction, afterAction }: { draftId: string; line: PendingUploadLine; beforeAction: () => Promise<boolean>; afterAction: () => void }) {
  const [productId, setProductId] = useState<string>("");
  const [options, setOptions] = useState(line.candidates);
  const [quantity, setQuantity] = useState(line.quantity && QTY.test(line.quantity.trim()) ? line.quantity.trim() : "");
  // The unit written on the PO is kept unless the customer changes it; with none, the chosen product's unit.
  const [unit, setUnit] = useState(line.unit ?? "");
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<CatalogueItem[]>([]);
  const [busy, setBusy] = useState<"choose" | "drop" | null>(null);

  useEffect(() => {
    const t = term.trim();
    if (t.length < 2) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/portal/catalogue?q=${encodeURIComponent(t)}`, { signal: ctrl.signal });
        const body = (await res.json()) as { items?: CatalogueItem[] };
        setFound(body.items ?? []);
      } catch {
        /* aborted or offline */
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [term]);

  async function act(kind: "choose" | "drop") {
    setBusy(kind);
    try {
      if (!(await beforeAction())) return;
      const res = await fetch(`/api/portal/drafts/${draftId}/upload-lines/${line.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind === "drop" ? { action: "drop" } : { action: "choose", productId, quantity: quantity.trim(), unit: (unit.trim() || chosen?.unit || "").toUpperCase() }),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (!res.ok || !body?.success) return void toast.error(body?.message ?? "That did not work.");
      afterAction();
    } catch {
      toast.error("That did not work. Check your connection.");
    } finally {
      setBusy(null);
    }
  }

  const shownFound = term.trim().length >= 2 ? found : [];
  const qtyOk = QTY.test(quantity.trim()) && Number(quantity) > 0;
  const chosen = options.find((o) => o.productId === productId);
  const field = "min-h-8 rounded-lg border border-amber-300 bg-white px-2 text-sm";
  return (
    <li className="rounded-lg border border-amber-200 bg-white px-3 py-2">
      <p className="text-sm">
        <span className="text-[#5E6B63]">Line {line.lineNumber} of your file: </span>
        <span className="font-semibold text-[#17251E]">&ldquo;{line.description}&rdquo;</span>
        {line.quantity ? (
          <span className="text-[#5E6B63]">
            {" "}
            · {line.quantity}
            {line.unit ? ` ${line.unit}` : ""}
          </span>
        ) : null}
        {line.customerPrice ? <span className="text-[#5E6B63]"> · your price {line.customerPrice}</span> : null}
      </p>
      <p className="mt-0.5 text-xs text-amber-900">{UPLOAD_REASON_TEXT[line.reason]}</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto_auto_auto_auto] sm:items-end">
        <div className="space-y-2">
          <label className="block text-xs font-semibold text-[#17251E]">
            Product
            <select value={productId} onChange={(e) => setProductId(e.target.value)} className={`mt-1 block w-full ${field}`}>
              <option value="">{options.length ? "Choose…" : "No suggestions — search below"}</option>
              {options.map((o) => (
                <option key={o.productId} value={o.productId}>
                  {o.name} (per {o.unit}){o.productId === line.suggestedProductId ? " — suggested" : ""}
                </option>
              ))}
            </select>
          </label>
          <div className="relative">
            <label className="sr-only" htmlFor={`find-${line.id}`}>
              Search another product
            </label>
            <input id={`find-${line.id}`} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Or search another product" autoComplete="off" className={`w-full ${field}`} />
            {shownFound.length > 0 ? (
              <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-auto rounded-lg border border-[#D9DED7] bg-white shadow-lg">
                {shownFound.map((f) => (
                  <li key={f.id}>
                    <button
                      type="button"
                      className="block w-full px-3 py-2 text-left text-sm hover:bg-[#E8F1EA]"
                      onClick={() => {
                        setOptions((o) => (o.some((x) => x.productId === f.id) ? o : [...o, { productId: f.id, name: f.name, unit: f.unit }]));
                        setProductId(f.id);
                        setTerm("");
                        setFound([]);
                      }}
                    >
                      {f.name} <span className="text-[#5E6B63]">per {f.unit}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
        <label className="block text-xs font-semibold text-[#17251E]">
          Unit
          <input value={unit} maxLength={20} placeholder={chosen?.unit || "unit"} onChange={(e) => setUnit(e.target.value.toUpperCase())} className={`mt-1 block w-20 uppercase ${field}`} />
        </label>
        <label className="block text-xs font-semibold text-[#17251E]">
          Quantity
          <input inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-invalid={quantity !== "" && !qtyOk} className={`mt-1 block w-28 text-right tabular-nums ${field}`} />
        </label>
        <button type="button" disabled={busy !== null || !productId || !qtyOk} onClick={() => act("choose")} className="flex min-h-8 items-center gap-1.5 rounded-lg bg-[#173D2E] px-3 text-sm font-semibold text-white disabled:opacity-50">
          {busy === "choose" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
          Add to order
        </button>
        <button type="button" disabled={busy !== null} onClick={() => act("drop")} className="flex min-h-8 items-center gap-1.5 rounded-lg border border-[#D9DED7] px-3 text-sm font-semibold text-[#3D4A42] disabled:opacity-50">
          {busy === "drop" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <X className="h-4 w-4" aria-hidden />}
          Leave out
        </button>
      </div>
    </li>
  );
}
