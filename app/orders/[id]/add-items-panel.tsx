"use client";

/**
 * "Add items" on an existing order (POST /api/orders/[id]/lines). Shown
 * while the order is still before picking; after that the server refuses
 * and this offers a follow-up order for the same customer instead, so
 * extra items are always recorded somewhere and never lost.
 */
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { unitForProduct } from "@/lib/po-parse/units";

type Suggestion = { id: string; itemName: string; sapItemCode: string; unitOfMeasure: string | null; category?: string | null };
type Row = { key: string; query: string; productId: string | null; sapItemCode: string | null; description: string; quantity: string; unit: string; price: string; suggestions: Suggestion[]; open: boolean };

function blankRow(): Row {
  return { key: crypto.randomUUID(), query: "", productId: null, sapItemCode: null, description: "", quantity: "", unit: "", price: "", suggestions: [], open: false };
}

const DECIMAL = /^\d{1,14}(\.\d{1,4})?$/;

export default function AddItemsPanel(props: { orderId: string; amendable: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>(() => [blankRow()]);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const update = (key: string, patch: Partial<Row>) => setRows((prev) => prev.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  function search(key: string, value: string) {
    update(key, { query: value, open: true, productId: null, sapItemCode: null });
    clearTimeout(timers.current[key]);
    if (!value.trim()) return update(key, { suggestions: [] });
    timers.current[key] = setTimeout(() => {
      fetch(`/api/products?view=lookup&search=${encodeURIComponent(value.trim())}&pageSize=30`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => d.success && update(key, { suggestions: d.products ?? [] }))
        .catch(() => {});
    }, 250);
  }

  if (!props.amendable) {
    return (
      <Card className="gap-2 rounded-xl border-[#E8EBE6] bg-white px-4 py-2 shadow-none">
        <h2 className="text-sm font-bold text-[#17251E]">Customer added more items?</h2>
        <p className="text-xs text-gray-500">
          This order was already compared with its invoice, so its lines are fixed. Record the extra
          items on a follow-up order for the same customer. Its PO gets the word ADDITION, so the two orders stay apart.
        </p>
        <div>
          <a href={`/orders/new?repeatFrom=${props.orderId}&followUp=1`} className="inline-flex items-center gap-2 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50">
            <Plus size={14} /> Create follow-up order
          </a>
        </div>
      </Card>
    );
  }

  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)} className="w-fit text-xs">
        <Plus size={14} /> Add items to this order
      </Button>
    );
  }

  async function submit() {
    setError(null);
    const started = rows.filter((r) => r.query.trim() || r.description.trim() || r.quantity.trim());
    if (started.length === 0) return setError("Add at least one item.");
    for (const [i, r] of started.entries()) {
      const desc = (r.description || r.query).trim();
      if (!desc) return setError(`Item ${i + 1}: enter a description or pick a product.`);
      if (!DECIMAL.test(r.quantity.trim()) || Number(r.quantity) <= 0) return setError(`Item ${i + 1}: quantity must be a positive number.`);
      if (!r.unit.trim()) return setError(`Item ${i + 1}: enter a unit (KG, EA, PNT...).`);
      if (r.price.trim() && !DECIMAL.test(r.price.trim())) return setError(`Item ${i + 1}: unit price must be a number.`);
    }
    setSaving(true);
    try {
      const response = await fetch(`/api/orders/${props.orderId}/lines`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: reason.trim() || null,
          lines: started.map((r) => ({
            originalProductDescription: (r.description || r.query).trim(),
            productId: r.productId,
            sapItemCodeSnapshot: r.sapItemCode,
            requestedQuantity: r.quantity.trim(),
            requestedUnitCode: r.unit.trim().toUpperCase(),
            customerUnitPrice: r.price.trim() || null,
          })),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) {
        setError(data.message ?? "Unable to add the items.");
        return;
      }
      toast.success(`${started.length} item${started.length === 1 ? "" : "s"} added`, { description: "Recorded on the order timeline." });
      setRows([blankRow()]);
      setReason("");
      setOpen(false);
      router.refresh();
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="gap-3 rounded-xl border-[#E8EBE6] bg-white p-5 shadow-none">
      <div>
        <h2 className="text-sm font-bold text-[#17251E]">Add items to this order</h2>
        <p className="text-xs text-gray-500">New lines are appended after the existing ones and recorded on the timeline; existing lines are not changed.</p>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription className="text-xs">{error}</AlertDescription>
        </Alert>
      )}
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.key} className="grid grid-cols-12 gap-2">
            <div className="relative col-span-12 md:col-span-6">
              <Input
                value={r.query}
                placeholder="Product (SAP code or name) or free description"
                onChange={(e) => search(r.key, e.target.value)}
                onFocus={() => r.query.trim() && search(r.key, r.query)}
                onBlur={() => update(r.key, { open: false })}
                className="h-9 text-xs md:text-xs"
              />
              {r.open && r.suggestions.length > 0 && (
                <div onMouseDown={(e) => e.preventDefault()} className="absolute left-0 top-full z-40 mt-1 max-h-64 w-full overflow-x-hidden overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-xl">
                  {r.suggestions.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() =>
                        update(r.key, {
                          query: p.itemName,
                          description: r.description || p.itemName,
                          productId: p.id,
                          sapItemCode: p.sapItemCode,
                          unit: r.unit || unitForProduct(p) || "",
                          open: false,
                        })
                      }
                      className="block w-full border-b border-gray-50 px-3 py-2 text-left text-xs hover:bg-[#EEF3EF]"
                    >
                      <span className="block font-medium text-gray-900">{p.itemName}</span>
                      <span className="text-[10px] text-gray-500">{p.sapItemCode}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <Input value={r.quantity} onChange={(e) => update(r.key, { quantity: e.target.value })} placeholder="Qty" inputMode="decimal" className="col-span-3 h-9 text-xs md:col-span-2 md:text-xs" />
            <Input value={r.unit} onChange={(e) => update(r.key, { unit: e.target.value.toUpperCase() })} placeholder="Unit" className="col-span-3 h-9 text-xs md:col-span-1 md:text-xs" />
            <Input value={r.price} onChange={(e) => update(r.key, { price: e.target.value })} placeholder="Price (optional)" inputMode="decimal" className="col-span-4 h-9 text-xs md:col-span-2 md:text-xs" />
            <Button type="button" variant="ghost" size="icon" aria-label="Remove item" onClick={() => setRows((prev) => (prev.length > 1 ? prev.filter((x) => x.key !== r.key) : prev))} className="col-span-2 h-9 md:col-span-1">
              <Trash2 size={14} />
            </Button>
          </div>
        ))}
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={() => setRows((prev) => [...prev, blankRow()])} className="w-fit text-xs">
        <Plus size={14} /> Another item
      </Button>
      <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Why / who asked (e.g. customer phoned 10:30, extra tomatoes)" className="h-9 text-xs md:text-xs" />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button type="button" size="sm" disabled={saving} onClick={submit} className="bg-[#173D2E] hover:bg-[#24543F]">
          {saving && <Loader2 className="animate-spin" />}
          Add items
        </Button>
      </div>
    </Card>
  );
}
