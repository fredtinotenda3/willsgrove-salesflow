"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, CheckCircle2, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { ProductPicture } from "@/components/product-picture";
import { lineProblem, RECEIPT_REASONS } from "@/lib/portal/receiving-core";
import { portalMoney, portalQuantity } from "@/lib/portal/format";
import type { ClaimTarget, ReceiptLine } from "@/lib/portal/receiving";

type Entry = { quantity: string; reason: string; price: string; note: string; photos: File[] };
const EMPTY: Entry = { quantity: "", reason: "", price: "", note: "", photos: [] };
const FIELD = "h-9 lg:h-7 w-full rounded-md border border-[#B9C6BC] bg-white px-2 text-sm text-[#17251E] aria-[invalid=true]:border-red-600";
const MAX_PHOTOS_PER_LINE = 4;

/** Phone photos are several MB; the server accepts about 4 MB a request. A photo is redrawn at 1600 px, which is enough to see the goods. */
async function shrink(file: File): Promise<File | null> {
  if (!file.type.startsWith("image/")) return file.size <= 4_000_000 ? file : null;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.82));
    return blob ? new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "photo"}.jpg`, { type: "image/jpeg" }) : null;
  } catch {
    return null; // not a picture this browser can open
  }
}

/**
 * Milestone 68 -- the invoice, line by line, with a place to say what was wrong with each. It confirms a delivery
 * (dispatchId given) or claims on the invoice afterwards. Lines left empty are good.
 */
export function ReceiptForm({ orderId, dispatchId, lines, currency, showPrices, receiver }: { orderId: string; dispatchId: string | null; lines: ReceiptLine[]; currency: string; showPrices: boolean; receiver: string }) {
  const router = useRouter();
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const [receivedBy, setReceivedBy] = useState(receiver);
  const [open, setOpen] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  // Saved already, but these photos did not go through.
  const [unsent, setUnsent] = useState<{ target: ClaimTarget; file: File }[] | null>(null);

  const of = (k: string) => entries[k] ?? EMPTY;
  const set = (k: string, patch: Partial<Entry>) => setEntries((all) => ({ ...all, [k]: { ...(all[k] ?? EMPTY), ...patch } }));
  const touched = (e: Entry) => e.quantity.trim() !== "" || e.reason !== "" || e.price.trim() !== "";
  const wrong = new Map(lines.flatMap((l) => {
    const e = of(l.key);
    const p = touched(e) ? lineProblem({ problemQuantity: e.quantity, reason: e.reason || null, expectedPrice: e.price || null }, l.max, l.price) : e.photos.length > 0 || e.note.trim() ? "say what was wrong, or clear the note and photos" : null;
    return p ? [[l.key, p] as const] : [];
  }));
  const claimed = lines.filter((l) => touched(of(l.key)));

  async function sendPhotos(items: { target: ClaimTarget; file: File }[]) {
    const failed: typeof items = [];
    for (const item of items) {
      const small = await shrink(item.file);
      if (!small) {
        toast.error(`${item.file.name}: this file could not be read, or it is a document over 4 MB.`);
        continue;
      }
      const form = new FormData();
      form.append("file", small);
      form.append("lineId", item.target.claimLineId);
      const res = await fetch(`/api/portal/orders/${orderId}/claims/${item.target.claimId}/photos`, { method: "POST", body: form }).catch(() => null);
      if (!res?.ok) failed.push(item);
    }
    return failed;
  }

  function finish() {
    router.push(`/portal/orders/${orderId}`);
    router.refresh();
  }

  async function submit() {
    setTried(true);
    if (wrong.size > 0) {
      const first = [...wrong.keys()][0]!;
      document.getElementById(`q-${first}`)?.focus();
      return;
    }
    const submission = key ?? crypto.randomUUID();
    setKey(submission);
    setBusy(true);
    try {
      const body = (l: ReceiptLine) => {
        const e = of(l.key);
        return { problemQuantity: e.quantity.trim() || "0", reason: e.reason || null, note: e.note.trim() || null, expectedPrice: e.price.trim() || null };
      };
      const res = await fetch(dispatchId ? `/api/portal/orders/${orderId}/deliveries/${dispatchId}/confirm` : `/api/portal/orders/${orderId}/claims`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(dispatchId ? { receivedBy: receivedBy.trim() || null, lines: lines.map((l) => ({ dispatchLineId: l.key, ...body(l) })) } : { key: submission, lines: claimed.map((l) => ({ invoiceLineId: l.key, ...body(l) })) }),
      });
      const answer = (await res.json().catch(() => null)) as { success?: boolean; message?: string; claims?: string[]; targets?: ClaimTarget[] } | null;
      if (!res.ok || !answer?.success) {
        toast.error(answer?.message ?? "This could not be saved. Try again.");
        return;
      }
      const failed = await sendPhotos(lines.flatMap((l) => {
        const target = answer.targets?.find((t) => t.key === l.key);
        return target ? of(l.key).photos.map((file) => ({ target, file })) : [];
      }));
      toast.success(answer.claims?.length ? `Saved. Claim ${answer.claims.join(", ")} was sent to Willsgrove.` : "Delivery confirmed. Thank you.");
      if (failed.length > 0) setUnsent(failed);
      else finish();
    } catch {
      toast.error("No connection. Try again: it will not be sent twice.");
    } finally {
      setBusy(false);
    }
  }

  if (unsent) {
    return (
      <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
        <p className="font-bold text-amber-950">Your claim is saved, but {unsent.length} photo{unsent.length === 1 ? " was" : "s were"} not sent.</p>
        <div className="mt-3 flex gap-2">
          <button type="button" disabled={busy} onClick={async () => { setBusy(true); const left = await sendPhotos(unsent); setBusy(false); if (left.length > 0) setUnsent(left); else finish(); }} className="min-h-9 rounded-lg bg-[#173D2E] px-4 font-semibold text-white disabled:opacity-60">{busy ? "Sending…" : "Send the photos again"}</button>
          <button type="button" disabled={busy} onClick={finish} className="min-h-9 rounded-lg border border-[#B9C6BC] bg-white px-4 font-semibold text-[#3D4A42]">Continue without them</button>
        </div>
      </div>
    );
  }

  const cols = showPrices ? "lg:grid-cols-[2rem_minmax(0,1fr)_7rem_6rem_6.5rem_12.5rem_7rem_6.5rem]" : "lg:grid-cols-[2rem_minmax(0,1fr)_7rem_6.5rem_12.5rem_7rem_6.5rem]";
  const severalInvoices = new Set(lines.map((l) => l.invoiceNumber)).size > 1;
  return (
    <div>
      <div className="rounded-t-2xl border border-[#E1E7E2] bg-white">
        <div aria-hidden className={`hidden gap-2 border-b border-[#E1E7E2] bg-[#F1F5F1] px-3 py-2 text-xs font-semibold text-[#3D4A42] lg:grid ${cols}`}>
          <span>#</span><span>Product</span><span className="text-right">{dispatchId ? "Sent to you" : "Invoiced"}</span>
          {showPrices ? <span className="text-right">Price</span> : null}
          <span className="text-right">{dispatchId ? "Not accepted" : "Claim quantity"}</span><span>What was wrong</span><span>Price expected</span><span>Note, photo</span>
        </div>
        <ol className="divide-y divide-[#EEF2EE]">
          {lines.map((l, i) => {
            const e = of(l.key);
            const p = tried ? wrong.get(l.key) : undefined;
            const active = touched(e);
            // On a phone the fields of a line appear only when it has a problem.
            const folded = open === l.key || active ? "" : "max-lg:hidden";
            return (
              <li key={l.key} className={active ? "bg-[#FFF8F1]" : undefined}>
                <div className={`grid grid-cols-2 items-center gap-2 px-3 py-2 lg:py-1 ${cols}`}>
                  <span className="hidden text-center text-sm text-[#5E6B63] lg:block">{i + 1}</span>
                  <span className="col-span-2 flex min-w-0 items-center gap-2 lg:col-span-1">
                    <ProductPicture name={l.name} size={18} className="rounded-md" />
                    <span className="min-w-0 text-sm font-medium text-[#17251E]">{l.name}{severalInvoices && l.invoiceNumber ? <span className="block text-xs font-normal text-[#5E6B63]">Invoice {l.invoiceNumber}</span> : null}</span>
                  </span>
                  <span className="text-sm tabular-nums lg:text-right">{portalQuantity(l.quantity)} {l.unit}{l.max !== l.quantity ? <span className="block text-xs text-[#5E6B63]">{portalQuantity(l.max)} left to claim</span> : null}</span>
                  {showPrices ? <span className="text-right text-sm tabular-nums">{l.price ? portalMoney(l.price, currency) : "—"}</span> : null}
                  <label className={`text-xs text-[#3D4A42] ${folded}`}><span className="lg:sr-only">{dispatchId ? "Not accepted" : "Claim quantity"}</span>
                    <input id={`q-${l.key}`} inputMode="decimal" value={e.quantity} placeholder="0" aria-invalid={Boolean(p)} aria-describedby={p ? `e-${l.key}` : undefined} onChange={(ev) => set(l.key, { quantity: ev.target.value })} className={`${FIELD} text-right tabular-nums`} />
                  </label>
                  <label className={`text-xs text-[#3D4A42] ${folded}`}><span className="lg:sr-only">What was wrong</span>
                    <select value={e.reason} onChange={(ev) => set(l.key, { reason: ev.target.value })} className={FIELD}>
                      <option value="">Nothing</option>
                      {RECEIPT_REASONS.map((r) => <option key={r.value} value={r.value}>{r.hint || r.value}</option>)}
                    </select>
                  </label>
                  <label className={`text-xs text-[#3D4A42] ${folded}`}><span className="lg:sr-only">Price expected</span>
                    <input inputMode="decimal" value={e.price} disabled={!l.canClaimPrice} placeholder={l.canClaimPrice ? "" : "—"} title={l.canClaimPrice ? "Only if the invoiced price is too high" : "No price can be claimed on this line"} onChange={(ev) => set(l.key, { price: ev.target.value })} className={`${FIELD} text-right tabular-nums disabled:bg-[#F1F5F1]`} />
                  </label>
                  <button type="button" aria-expanded={open === l.key} onClick={() => setOpen(open === l.key ? null : l.key)} className="flex h-9 items-center justify-center gap-1.5 self-end lg:h-7 rounded-md border border-[#B9C6BC] bg-white px-2 text-xs font-semibold text-[#3D4A42] hover:bg-[#F1F5F1]">
                    <Camera className="h-4 w-4" aria-hidden /><span className="lg:hidden">{folded ? "Something wrong?" : e.photos.length > 0 ? `${e.photos.length} photo${e.photos.length === 1 ? "" : "s"}` : "Note, photo"}</span><span className="max-lg:hidden">{e.photos.length > 0 ? e.photos.length : "Add"}</span><span className="sr-only"> note or photo for {l.name}</span>
                  </button>
                </div>
                {p ? <p id={`e-${l.key}`} role="alert" className="px-3 pb-2 text-sm font-semibold text-red-800">{l.name}: {p}.</p> : null}
                {open === l.key ? (
                  <div className="grid gap-2 px-3 pb-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                    <label className="text-xs text-[#3D4A42]">Explain, if you want
                      <input value={e.note} maxLength={500} onChange={(ev) => set(l.key, { note: ev.target.value })} className={FIELD} />
                    </label>
                    <label className="text-xs text-[#3D4A42]">Photos or a PDF, up to {MAX_PHOTOS_PER_LINE}
                      <input type="file" accept="image/*,application/pdf" multiple onChange={(ev) => set(l.key, { photos: [...(ev.target.files ?? [])].slice(0, MAX_PHOTOS_PER_LINE) })} className="block text-sm file:mr-2 file:rounded-md file:border file:border-[#B9C6BC] file:bg-white file:px-3 file:py-1.5 file:font-semibold file:text-[#3D4A42]" />
                    </label>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      </div>
      <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 rounded-b-lg border border-t-0 border-[#E1E7E2] bg-white/95 px-3 py-2 shadow-[0_-4px_12px_rgba(0,0,0,0.06)] backdrop-blur">
        {dispatchId ? (
          <label className="flex items-center gap-2 text-sm text-[#3D4A42]">Received by
            <input value={receivedBy} maxLength={120} onChange={(ev) => setReceivedBy(ev.target.value)} className={`${FIELD} max-w-48`} />
          </label>
        ) : null}
        <p aria-live="polite" className="text-sm text-[#3D4A42]">
          {claimed.length === 0 ? (dispatchId ? <span className="flex items-center gap-1.5 font-semibold text-[#1F7A4D]"><CheckCircle2 className="h-4 w-4" aria-hidden />All {lines.length} product{lines.length === 1 ? "" : "s"} received in good order</span> : "Enter a quantity or a price on the lines you claim.") : <span className="font-semibold text-[#9A3412]">{claimed.length} line{claimed.length === 1 ? "" : "s"} to claim, {lines.length - claimed.length} good</span>}
        </p>
        <button type="button" disabled={busy || (!dispatchId && claimed.length === 0)} onClick={submit} className="ml-auto flex min-h-9 items-center gap-2 rounded-xl bg-[#173D2E] px-6 py-3 text-base font-bold text-white hover:bg-[#1F4D3A] disabled:opacity-50">
          {busy ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Send className="h-5 w-5" aria-hidden />}
          {dispatchId ? (claimed.length === 0 ? "Confirm delivery" : "Confirm and send claims") : "Send claims"}
        </button>
      </div>
    </div>
  );
}
