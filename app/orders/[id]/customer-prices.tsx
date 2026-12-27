"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { ProductPicture } from "@/components/product-picture";
import { formatCurrencyAmount } from "@/lib/format/currency";
import type { PriceCheckLine, PriceSave } from "@/lib/portal/price-check";

const PRICE = /^\d{1,10}(\.\d{1,4})?$/;
const plain = (v: string) => String(Number(v));

/** Milestone 66 -- every price the customer wrote, next to ours. Each must be settled before the order can be accepted. */
export function CustomerPrices({ orderId, currency, lines, canChangeList }: { orderId: string; currency: string; lines: PriceCheckLine[]; canChangeList: boolean }) {
  return (
    <section id="customer-prices" aria-labelledby="customer-prices-h" className="mt-3 rounded-xl border-2 border-amber-400 bg-white p-4">
      <h3 id="customer-prices-h" className="flex items-center gap-2 text-sm font-bold text-amber-950">
        <AlertTriangle className="h-4 w-4" aria-hidden />
        The customer wrote {lines.length === 1 ? "this price" : `these ${lines.length} prices`}. Is {lines.length === 1 ? "it" : "each one"} right, and agreed?
      </h3>
      <p className="mt-1 text-xs text-[#3D4A42]">Confirm the price, or type the one you agreed with them. It is saved to Prices, so their next order fetches it.</p>
      <ul className="mt-3 divide-y divide-amber-100">
        {lines.map((l) => (
          <Row key={l.lineId} orderId={orderId} currency={currency} line={l} canChangeList={canChangeList} />
        ))}
      </ul>
    </section>
  );
}

function Row({ orderId, currency, line, canChangeList }: { orderId: string; currency: string; line: PriceCheckLine; canChangeList: boolean }) {
  const router = useRouter();
  const [price, setPrice] = useState(plain(line.written));
  const [save, setSave] = useState<PriceSave>(line.canSave ? "CUSTOMER" : "ORDER");
  const [busy, setBusy] = useState(false);
  const ok = PRICE.test(price.trim()) && Number(price) > 0;
  const gap = line.ours !== null && Number(line.ours) > 0 ? ((Number(line.written) - Number(line.ours)) / Number(line.ours)) * 100 : null;

  async function confirm() {
    setBusy(true);
    try {
      const res = await fetch(`/api/orders/${orderId}/lines/${line.lineId}/price-check`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ price: price.trim(), save }) });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (!res.ok || !body?.success) return void toast.error(body?.message ?? "That did not work.");
      toast.success(`${line.product}: ${formatCurrencyAmount(currency, price.trim())} confirmed${save === "ORDER" ? " for this order" : " and saved to Prices"}.`);
      router.refresh();
    } catch {
      toast.error("That did not work. Check your connection.");
    } finally {
      setBusy(false);
    }
  }

  const field = "mt-1 block min-h-10 rounded-lg border border-[#C9D2C9] bg-white px-2 text-sm font-normal";
  return (
    <li className="flex flex-wrap items-end gap-x-4 gap-y-2 py-2">
      <div className="flex min-w-60 flex-1 items-center gap-3">
        <ProductPicture name={line.product} size={30} />
        <div className="text-sm">
          <p className="font-semibold text-[#17251E]">
            {line.lineNumber}. {line.product}
          </p>
          <p className="text-xs text-[#5E6B63]">
            {plain(line.quantity)} {line.unit}
          </p>
          <p className="mt-0.5 text-xs">
            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-bold text-amber-950">Customer {formatCurrencyAmount(currency, line.written)}</span>{" "}
            <span className="text-[#3D4A42]">
              {line.ours === null ? "We have no price for this product" : `Ours ${formatCurrencyAmount(currency, line.ours)}`}
              {gap !== null && line.canSave ? ` (${gap > 0 ? "+" : ""}${gap.toFixed(0)}%)` : ""}
            </span>
          </p>
          {!line.canSave ? <p className="mt-0.5 text-xs font-semibold text-amber-900">Ordered in {line.unit}, our price is per {line.productUnit ?? "another unit"}: kept for this order only.</p> : null}
        </div>
      </div>
      {line.ours !== null && line.canSave && Number(price) !== Number(line.ours) ? (
        <button type="button" onClick={() => setPrice(plain(line.ours!))} className="min-h-10 text-xs font-semibold text-[#1F7A4D] hover:underline">
          Use our price
        </button>
      ) : null}
      <label className="text-xs font-semibold text-[#17251E]">
        Agreed price
        <input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} aria-invalid={!ok} className={`${field} w-24 text-right tabular-nums ${ok ? "" : "border-red-600"}`} />
      </label>
      {line.canSave ? (
        <label className="text-xs font-semibold text-[#17251E]">
          Save it for
          <select value={save} onChange={(e) => setSave(e.target.value as PriceSave)} className={`${field} w-44`}>
            <option value="CUSTOMER">This customer</option>
            {canChangeList ? <option value="EVERYONE">Everyone on the price list</option> : null}
            <option value="ORDER">This order only</option>
          </select>
        </label>
      ) : null}
      <button type="button" disabled={busy || !ok} onClick={confirm} className="flex min-h-10 items-center gap-1.5 rounded-lg bg-[#173D2E] px-4 text-sm font-semibold text-white disabled:opacity-50">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
        Confirm
      </button>
    </li>
  );
}
