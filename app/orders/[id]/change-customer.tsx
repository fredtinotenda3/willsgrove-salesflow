"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowRight, Loader2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MIN_REASON_LENGTH, type LinePriceDiff } from "@/lib/order-customer-change-core";
import type { CustomerCard, CustomerChangePreview } from "@/lib/order-customer-change";
import { Field, useReprintToast } from "./order-editing";

/**
 * Milestone 48 (redesign Stage 4) -- "Change customer", separate from "Edit details". Pick the customer (SAP code,
 * branch/store code, currency and price list shown so near-identical branches can be told apart), see the preview,
 * choose the delivery location, decide on prices (kept by default), give a reason, save. Every rule is enforced
 * again on the server; this dialog only shows what the server said.
 */
type Hit = { id: string; name: string; sapCustomerCode: string | null; branchCode: string | null; storeCode: string | null; currencyCode: string | null; priceList: { name: string } | null; primaryLocation: { label: string; city: string | null } | null };

const TYPED = "__typed__";

function describe(c: Pick<CustomerCard, "sapCustomerCode" | "branchCode" | "storeCode" | "currencyCode" | "priceListName">): string {
  return [c.sapCustomerCode ?? "No SAP code", c.branchCode ? `branch ${c.branchCode}` : null, c.storeCode ? `store ${c.storeCode}` : null, c.currencyCode ?? "no currency", c.priceListName ?? "no price list"].filter(Boolean).join(" · ");
}

function priceText(v: string | null, currency: string) {
  return v === null ? "no price" : `${currency} ${Number(v).toFixed(2)}`;
}

function outcome(d: LinePriceDiff, reprice: boolean): string {
  if (d.kind === "no-product") return "Kept (no product linked)";
  if (d.kind === "no-new-price") return "Kept (no price for new customer)";
  if (d.kind === "same") return "Same price";
  return reprice ? "Changes" : "Kept";
}

export function ChangeCustomerButton({ orderId, currentCustomerName }: { orderId: string; currentCustomerName: string }) {
  const router = useRouter();
  const done = useReprintToast(orderId);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState<CustomerChangePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [locationId, setLocationId] = useState<string>(TYPED);
  const [address, setAddress] = useState("");
  const [reprice, setReprice] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function reset() {
    setQuery("");
    setHits([]);
    setPreview(null);
    setLocationId(TYPED);
    setAddress("");
    setReprice(false);
    setReason("");
    setError(null);
  }

  function search(value: string) {
    setQuery(value);
    if (timer.current) clearTimeout(timer.current);
    if (value.trim().length < 2) return setHits([]);
    timer.current = setTimeout(() => {
      setSearching(true);
      fetch(`/api/customers?search=${encodeURIComponent(value.trim())}&pageSize=20&status=ACTIVE`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => setHits(d.success ? (d.customers ?? []) : []))
        .catch(() => setError("Could not search customers."))
        .finally(() => setSearching(false));
    }, 250);
  }

  async function choose(hit: Hit) {
    setHits([]);
    setError(null);
    setLoadingPreview(true);
    try {
      const r = await fetch(`/api/orders/${orderId}/customer?customerId=${encodeURIComponent(hit.id)}`, { cache: "no-store" });
      const d = (await r.json().catch(() => ({}))) as { success?: boolean; message?: string; preview?: CustomerChangePreview };
      if (!r.ok || !d.success || !d.preview) return setError(d.message ?? "Unable to prepare the preview.");
      setPreview(d.preview);
      const def = d.preview.locations.find((l) => l.isDefault) ?? d.preview.locations[0];
      setLocationId(def ? def.id : TYPED);
      setAddress("");
    } catch {
      setError("Could not reach the server.");
    } finally {
      setLoadingPreview(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!preview) return;
    setError(null);
    if (reason.trim().length < MIN_REASON_LENGTH) return setError(`Say why the customer is changing (at least ${MIN_REASON_LENGTH} characters).`);
    if (locationId === TYPED && !address.trim()) return setError("Choose a delivery location or type the delivery address.");
    setSaving(true);
    try {
      const r = await fetch(`/api/orders/${orderId}/customer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerId: preview.to.id,
          customerLocationId: locationId === TYPED ? null : locationId,
          deliveryAddress: locationId === TYPED ? address.trim() : null,
          reprice,
          reason: reason.trim(),
          expectedUpdatedAt: preview.expectedUpdatedAt,
        }),
      });
      const d = (await r.json().catch(() => ({}))) as { success?: boolean; message?: string; changed?: boolean; repricedLines?: number };
      if (!r.ok || !d.success) return setError(d.message ?? "Unable to change the customer.");
      setOpen(false);
      done(d.changed === false ? "Nothing changed: the order already belongs to that customer" : `Customer changed to ${preview.to.name}${reprice ? ` · ${d.repricedLines ?? 0} line price(s) updated` : ""}`);
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setSaving(false);
    }
  }

  const changing = preview ? preview.lines.filter((l) => l.kind === "different").length : 0;

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => { reset(); setOpen(true); }} className="text-xs">
        <Users size={13} /> Change customer
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <form onSubmit={save} className="space-y-4">
            <DialogHeader>
              <DialogTitle className="text-base">Change customer</DialogTitle>
              <DialogDescription className="text-xs">
                Moves this order to another customer or branch. You will see every change before saving, and it is recorded with your reason.
              </DialogDescription>
            </DialogHeader>

            {error && (
              <Alert variant="destructive">
                <AlertDescription className="text-xs">{error}</AlertDescription>
              </Alert>
            )}

            <Field label="New customer" hint="Search by name, SAP code, branch or store code, or town.">
              <div className="relative">
                <Input value={query} onChange={(e) => search(e.target.value)} placeholder={`Currently ${currentCustomerName}`} className="h-9 text-xs md:text-xs" aria-label="Search customers" />
                {(hits.length > 0 || searching) && (
                  <div className="absolute left-0 top-full z-50 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-xl">
                    {searching && hits.length === 0 ? <p className="px-3 py-2 text-xs text-[#5E6B63]">Searching…</p> : null}
                    {hits.map((c) => (
                      <button key={c.id} type="button" onClick={() => void choose(c)} className="block w-full border-b border-gray-50 px-3 py-2 text-left text-xs hover:bg-[#EEF3EF] focus-visible:bg-[#EEF3EF] focus-visible:outline-none">
                        <span className="block font-medium text-gray-900">{c.name}</span>
                        <span className="text-[11px] text-[#5E6B63]">
                          {describe({ sapCustomerCode: c.sapCustomerCode, branchCode: c.branchCode, storeCode: c.storeCode, currencyCode: c.currencyCode, priceListName: c.priceList?.name ?? null })}
                          {c.primaryLocation ? ` · ${c.primaryLocation.label}${c.primaryLocation.city ? `, ${c.primaryLocation.city}` : ""}` : ""}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </Field>

            {loadingPreview && (
              <p className="flex items-center gap-2 text-xs text-[#5E6B63]">
                <Loader2 size={14} className="animate-spin" /> Preparing the preview…
              </p>
            )}

            {preview && !loadingPreview && (
              <div className="space-y-4">
                <div className="grid items-center gap-2 rounded-lg border border-[#E8EBE6] p-3 text-xs sm:grid-cols-[1fr_auto_1fr]">
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-[#5E6B63]">From</p>
                    <p className="font-semibold text-[#17251E]">{preview.from.name}</p>
                    <p className="text-[11px] text-[#5E6B63]">{describe(preview.from)}</p>
                  </div>
                  <ArrowRight size={16} className="hidden text-[#5E6B63] sm:block" aria-hidden />
                  <div>
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-[#5E6B63]">To</p>
                    <p className="font-semibold text-[#17251E]">{preview.to.name}</p>
                    <p className="text-[11px] text-[#5E6B63]">{describe(preview.to)}</p>
                  </div>
                </div>

                {preview.blocked ? (
                  <Alert variant="destructive">
                    <AlertDescription className="text-xs">
                      <span className="font-semibold">Cannot change: </span>
                      {preview.blocked}
                    </AlertDescription>
                  </Alert>
                ) : (
                  <>
                    <fieldset className="space-y-2">
                      <legend className="text-[11px] font-semibold text-gray-600">Deliver to</legend>
                      <p className="text-[11px] text-[#5E6B63]">
                        Now: {preview.currentLocationLabel ? `${preview.currentLocationLabel} -- ` : ""}
                        {preview.currentAddress ?? "no address"}
                      </p>
                      {preview.locations.map((l) => (
                        <label key={l.id} className="flex cursor-pointer items-start gap-2 rounded-md border border-[#E8EBE6] px-3 py-2 text-xs has-[:checked]:border-[#173D2E] has-[:checked]:bg-[#F1F5EE]">
                          <input type="radio" name="location" value={l.id} checked={locationId === l.id} onChange={() => setLocationId(l.id)} className="mt-0.5" />
                          <span>
                            <span className="font-semibold">{l.label}</span>
                            {l.isDefault ? <span className="ml-1 text-[10px] text-[#5E6B63]">(default)</span> : null}
                            <span className="block text-[11px] text-[#5E6B63]">{l.address}</span>
                          </span>
                        </label>
                      ))}
                      <label className="flex cursor-pointer items-start gap-2 rounded-md border border-[#E8EBE6] px-3 py-2 text-xs has-[:checked]:border-[#173D2E] has-[:checked]:bg-[#F1F5EE]">
                        <input type="radio" name="location" value={TYPED} checked={locationId === TYPED} onChange={() => setLocationId(TYPED)} className="mt-0.5" />
                        <span className="w-full">
                          <span className="font-semibold">Type the address</span>
                          {locationId === TYPED && (
                            <Textarea value={address} onChange={(e) => setAddress(e.target.value)} maxLength={500} rows={2} className="mt-1 text-xs md:text-xs" aria-label="Delivery address" />
                          )}
                        </span>
                      </label>
                    </fieldset>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] font-semibold text-gray-600">Prices ({preview.orderCurrency})</p>
                        <div role="radiogroup" aria-label="Prices" className="flex gap-1 rounded-lg border border-[#E8EBE6] p-0.5 text-xs">
                          <button type="button" role="radio" aria-checked={!reprice} onClick={() => setReprice(false)} className={`rounded-md px-3 py-1 ${!reprice ? "bg-[#173D2E] font-semibold text-white" : "text-[#5E6B63]"}`}>
                            Keep current prices
                          </button>
                          <button type="button" role="radio" aria-checked={reprice} disabled={changing === 0} onClick={() => setReprice(true)} className={`rounded-md px-3 py-1 disabled:opacity-50 ${reprice ? "bg-[#173D2E] font-semibold text-white" : "text-[#5E6B63]"}`}>
                            Re-price ({changing})
                          </button>
                        </div>
                      </div>
                      <div className="overflow-x-auto rounded-lg border border-[#E8EBE6]">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#F7F8F6] text-[10px] uppercase tracking-wide text-[#5E6B63]">
                            <tr>
                              <th className="px-3 py-2">#</th>
                              <th className="px-3 py-2">Item</th>
                              <th className="px-3 py-2 text-right">Current</th>
                              <th className="px-3 py-2 text-right">New customer</th>
                              <th className="px-3 py-2">Result</th>
                            </tr>
                          </thead>
                          <tbody>
                            {preview.lines.map((l) => (
                              <tr key={l.id} className="border-t border-[#F0F2EE]">
                                <td className="px-3 py-1.5 tabular-nums">{l.lineNumber}</td>
                                <td className="px-3 py-1.5">{l.description}</td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{priceText(l.currentPrice, preview.orderCurrency)}</td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{l.kind === "no-product" ? "—" : priceText(l.newPrice, preview.orderCurrency)}</td>
                                <td className={`px-3 py-1.5 ${reprice && l.kind === "different" ? "font-semibold text-[#173D2E]" : "text-[#5E6B63]"}`}>{outcome(l, reprice)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <ul className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                      {preview.warnings.map((w) => (
                        <li key={w} className="flex gap-2">
                          <AlertTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
                          <span>{w}</span>
                        </li>
                      ))}
                    </ul>

                    <Field label="Reason (required)" hint={`At least ${MIN_REASON_LENGTH} characters. Kept on the order timeline and the audit log.`}>
                      <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} className="text-xs md:text-xs" />
                    </Field>
                  </>
                )}
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!preview || Boolean(preview.blocked) || saving || loadingPreview} className="bg-[#173D2E] hover:bg-[#24543F]">
                {saving && <Loader2 className="animate-spin" />}
                Change customer
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
