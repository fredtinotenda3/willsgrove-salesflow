"use client";

/**
 * Edit / delete controls for an order's lines and an "Edit details" dialog
 * for the order header. The server (lib/order-editing.ts) decides what is
 * allowed; these controls only show what the current stage permits and
 * explain why something is locked.
 */
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Lock, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { unitFromProductName } from "@/lib/po-parse/units";

const DECIMAL = /^\d{1,14}(\.\d{1,4})?$/;

export type EditableLine = {
  id: string;
  lineNumber: number;
  originalProductDescription: string;
  productId: string | null;
  productName: string | null;
  sapItemCodeSnapshot: string | null;
  requestedQuantity: string;
  requestedUnitCode: string;
  customerUnitPrice: string | null;
  salesNotes: string | null;
};

type Mode = "full" | "priceAndNotes" | "none";
type Suggestion = { id: string; itemName: string; sapItemCode: string; unitOfMeasure: string | null };

function useReprintToast(orderId: string) {
  return (title: string) =>
    toast.success(title, {
      description: "Recorded on the order timeline. Reprint the Warehouse Assembly Form if it was already printed.",
      action: { label: "Open form", onClick: () => window.open(`/orders/${orderId}/assembly-form`, "_blank", "noopener") },
    });
}

function Field(props: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px] font-semibold text-gray-600">{props.label}</Label>
      {props.children}
      {props.hint && <p className="text-[10px] text-gray-400">{props.hint}</p>}
    </div>
  );
}

export function OrderLineActions({ orderId, line, mode, lockedReason, currency }: { orderId: string; line: EditableLine; mode: Mode; lockedReason: string | null; currency: string }) {
  const router = useRouter();
  const done = useReprintToast(orderId);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteReason, setDeleteReason] = useState("");

  const [description, setDescription] = useState(line.originalProductDescription);
  const [productId, setProductId] = useState<string | null>(line.productId);
  const [sapCode, setSapCode] = useState<string | null>(line.sapItemCodeSnapshot);
  const [productQuery, setProductQuery] = useState(line.productName ?? "");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [quantity, setQuantity] = useState(line.requestedQuantity);
  const [unit, setUnit] = useState(line.requestedUnitCode);
  const [price, setPrice] = useState(line.customerUnitPrice ?? "");
  const [notes, setNotes] = useState(line.salesNotes ?? "");
  const [reason, setReason] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  if (mode === "none") {
    return (
      <span title={lockedReason ?? "Locked"} className="inline-flex text-gray-300">
        <Lock size={13} aria-label={lockedReason ?? "Locked"} />
      </span>
    );
  }
  const structural = mode === "full";

  function resetForm() {
    setDescription(line.originalProductDescription);
    setProductId(line.productId);
    setSapCode(line.sapItemCodeSnapshot);
    setProductQuery(line.productName ?? "");
    setQuantity(line.requestedQuantity);
    setUnit(line.requestedUnitCode);
    setPrice(line.customerUnitPrice ?? "");
    setNotes(line.salesNotes ?? "");
    setReason("");
    setError(null);
  }

  function search(value: string) {
    setProductQuery(value);
    setShowSuggestions(true);
    if (timer.current) clearTimeout(timer.current);
    const mine = ++seq.current;
    if (!value.trim()) return setSuggestions([]);
    timer.current = setTimeout(() => {
      fetch(`/api/products?view=lookup&search=${encodeURIComponent(value.trim())}&pageSize=30`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => mine === seq.current && d.success && setSuggestions(d.products ?? []))
        .catch(() => {});
    }, 250);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const body: Record<string, unknown> = {};
    if (structural) {
      if (!description.trim()) return setError("Description is required.");
      if (!DECIMAL.test(quantity.trim()) || Number(quantity) <= 0) return setError("Quantity must be a positive number (up to 4 decimals).");
      if (!unit.trim()) return setError("Unit is required.");
      if (description.trim() !== line.originalProductDescription) body.originalProductDescription = description.trim();
      if (productId !== line.productId) {
        body.productId = productId;
        body.sapItemCodeSnapshot = sapCode;
      }
      if (quantity.trim() !== line.requestedQuantity) body.requestedQuantity = quantity.trim();
      if (unit.trim().toUpperCase() !== line.requestedUnitCode) body.requestedUnitCode = unit.trim().toUpperCase();
    }
    if (price.trim() && !DECIMAL.test(price.trim())) return setError("Unit price must be a number (up to 4 decimals).");
    const newPrice = price.trim() || null;
    if (newPrice !== line.customerUnitPrice && !(newPrice && line.customerUnitPrice && Number(newPrice) === Number(line.customerUnitPrice))) body.customerUnitPrice = newPrice;
    if ((notes.trim() || null) !== (line.salesNotes ?? null)) body.salesNotes = notes.trim() || null;
    if (Object.keys(body).length === 0) return setError("Nothing has changed.");
    if (reason.trim()) body.reason = reason.trim();

    setSaving(true);
    try {
      const response = await fetch(`/api/orders/${orderId}/lines/${line.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) return setError(data.message ?? "Unable to save the line.");
      setEditOpen(false);
      done(`Line ${line.lineNumber} updated`);
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    setSaving(true);
    try {
      const response = await fetch(`/api/orders/${orderId}/lines/${line.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: deleteReason.trim() || null }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) {
        toast.error("Line not removed", { description: data.message ?? "Unable to remove the line." });
        return;
      }
      setDeleteOpen(false);
      done(`Line ${line.lineNumber} removed`);
      router.refresh();
    } catch {
      toast.error("Could not reach the server.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex items-center justify-end gap-0.5">
      <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={`Edit line ${line.lineNumber}`} title={structural ? "Edit line" : "Edit price / notes"} onClick={() => { resetForm(); setEditOpen(true); }}>
        <Pencil size={13} />
      </Button>
      {structural && (
        <Button type="button" variant="ghost" size="icon" className="size-7 text-gray-400 hover:text-red-600" aria-label={`Remove line ${line.lineNumber}`} title="Remove line" onClick={() => { setDeleteReason(""); setDeleteOpen(true); }}>
          <Trash2 size={13} />
        </Button>
      )}

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={save} className="space-y-3">
            <DialogHeader>
              <DialogTitle className="text-base">Edit line {line.lineNumber}</DialogTitle>
              <DialogDescription className="text-xs">
                {structural ? "Correct anything on this line. The change and its reason are kept on the order timeline." : (lockedReason ?? "Only the price and notes can be corrected at this stage.")}
              </DialogDescription>
            </DialogHeader>
            {error && (
              <Alert variant="destructive">
                <AlertDescription className="text-xs">{error}</AlertDescription>
              </Alert>
            )}
            {structural && (
              <>
                <Field label="Catalogue product" hint={productId ? `Linked: ${sapCode ?? ""}` : "Not linked to a catalogue item"}>
                  <div className="relative">
                    <Input
                      value={productQuery}
                      onChange={(e) => search(e.target.value)}
                      onFocus={() => productQuery.trim() && search(productQuery)}
                      onBlur={() => setTimeout(() => setShowSuggestions(false), 150)}
                      placeholder="Search SAP code or name"
                      className="h-9 text-xs md:text-xs"
                    />
                    {showSuggestions && suggestions.length > 0 && (
                      <div className="absolute left-0 top-full z-50 mt-1 max-h-60 w-full overflow-x-hidden overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-xl">
                        {suggestions.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setProductId(p.id);
                              setSapCode(p.sapItemCode);
                              setProductQuery(p.itemName);
                              const derived = p.unitOfMeasure?.trim() || unitFromProductName(p.itemName);
                              if (derived) setUnit(derived);
                              setShowSuggestions(false);
                            }}
                            className="block w-full border-b border-gray-50 px-3 py-2 text-left text-xs hover:bg-[#EEF3EF]"
                          >
                            <span className="block font-medium text-gray-900">{p.itemName}</span>
                            <span className="text-[10px] text-gray-500">{p.sapItemCode}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {productId && (
                    <button type="button" onClick={() => { setProductId(null); setSapCode(null); setProductQuery(""); }} className="text-[10px] font-medium text-red-600 hover:underline">
                      Unlink product
                    </button>
                  )}
                </Field>
                <Field label="Description (as on the PO)">
                  <Input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} className="h-9 text-xs md:text-xs" />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Quantity">
                    <Input value={quantity} onChange={(e) => setQuantity(e.target.value)} inputMode="decimal" className="h-9 text-xs md:text-xs" />
                  </Field>
                  <Field label="Unit">
                    <Input value={unit} onChange={(e) => setUnit(e.target.value.toUpperCase())} maxLength={20} className="h-9 text-xs md:text-xs" />
                  </Field>
                </div>
              </>
            )}
            {!structural && (
              <p className="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
                {line.originalProductDescription} -- {line.requestedQuantity} {line.requestedUnitCode}
              </p>
            )}
            <Field label={`Unit price (${currency})`} hint="Leave empty to use the customer's price list.">
              <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" className="h-9 text-xs md:text-xs" />
            </Field>
            <Field label="Notes">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={2} className="text-xs md:text-xs" />
            </Field>
            <Field label="Reason for the change (optional)">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. customer called, wrong pack size keyed" className="h-9 text-xs md:text-xs" />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setEditOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving} className="bg-[#173D2E] hover:bg-[#24543F]">
                {saving && <Loader2 className="animate-spin" />}
                Save line
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove line {line.lineNumber}?</AlertDialogTitle>
            <AlertDialogDescription>
              {line.originalProductDescription} -- {line.requestedQuantity} {line.requestedUnitCode}. The removal is recorded on the order timeline and in the audit log.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input value={deleteReason} onChange={(e) => setDeleteReason(e.target.value)} maxLength={500} placeholder="Reason (optional)" className="h-9 text-xs md:text-xs" />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Keep line</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving}
              onClick={(event) => {
                event.preventDefault();
                void remove();
              }}
              className="bg-red-600 hover:bg-red-700"
            >
              {saving && <Loader2 className="animate-spin" />}
              Remove line
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export type EditableHeader = {
  customerId: string;
  customerName: string;
  customerPoReference: string | null;
  orderDate: string | null;
  requestedDeliveryDate: string | null;
  deliveryAddress: string | null;
  internalNotes: string | null;
};

type CustomerHit = { id: string; name: string; sapCustomerCode: string | null };

export function EditOrderDetailsButton({ orderId, header, canChangeCustomer }: { orderId: string; header: EditableHeader; canChangeCustomer: boolean }) {
  const router = useRouter();
  const done = useReprintToast(orderId);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customer, setCustomer] = useState<CustomerHit>({ id: header.customerId, name: header.customerName, sapCustomerCode: null });
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerHits, setCustomerHits] = useState<CustomerHit[]>([]);
  const [po, setPo] = useState(header.customerPoReference ?? "");
  const [orderDate, setOrderDate] = useState(header.orderDate ?? "");
  const [deliveryDate, setDeliveryDate] = useState(header.requestedDeliveryDate ?? "");
  const [address, setAddress] = useState(header.deliveryAddress ?? "");
  const [notes, setNotes] = useState(header.internalNotes ?? "");
  const [reason, setReason] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function reset() {
    setCustomer({ id: header.customerId, name: header.customerName, sapCustomerCode: null });
    setCustomerQuery("");
    setCustomerHits([]);
    setPo(header.customerPoReference ?? "");
    setOrderDate(header.orderDate ?? "");
    setDeliveryDate(header.requestedDeliveryDate ?? "");
    setAddress(header.deliveryAddress ?? "");
    setNotes(header.internalNotes ?? "");
    setReason("");
    setError(null);
  }

  function searchCustomers(value: string) {
    setCustomerQuery(value);
    if (timer.current) clearTimeout(timer.current);
    if (!value.trim()) return setCustomerHits([]);
    timer.current = setTimeout(() => {
      fetch(`/api/customers?search=${encodeURIComponent(value.trim())}&pageSize=20&status=ACTIVE`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => d.success && setCustomerHits(d.customers ?? []))
        .catch(() => {});
    }, 250);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const body: Record<string, unknown> = {};
    if (customer.id !== header.customerId) body.customerId = customer.id;
    if ((po.trim() || null) !== header.customerPoReference) body.customerPoReference = po.trim() || null;
    if ((orderDate || null) !== header.orderDate) body.orderDate = orderDate || null;
    if ((deliveryDate || null) !== header.requestedDeliveryDate) body.requestedDeliveryDate = deliveryDate || null;
    if ((address.trim() || null) !== header.deliveryAddress) body.deliveryAddress = address.trim() || null;
    if ((notes.trim() || null) !== header.internalNotes) body.internalNotes = notes.trim() || null;
    if (Object.keys(body).length === 0) return setError("Nothing has changed.");
    if (reason.trim()) body.reason = reason.trim();
    setSaving(true);
    try {
      const response = await fetch(`/api/orders/${orderId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) return setError(data.message ?? "Unable to save.");
      setOpen(false);
      done("Order details updated");
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => { reset(); setOpen(true); }} className="text-xs">
        <Pencil size={13} /> Edit details
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <form onSubmit={save} className="space-y-3">
            <DialogHeader>
              <DialogTitle className="text-base">Edit order details</DialogTitle>
              <DialogDescription className="text-xs">Changes and their reason are kept on the order timeline.</DialogDescription>
            </DialogHeader>
            {error && (
              <Alert variant="destructive">
                <AlertDescription className="text-xs">{error}</AlertDescription>
              </Alert>
            )}
            <Field label="Customer" hint={canChangeCustomer ? "Prices already on the lines are kept; check them after changing the customer." : "The customer can only be changed before picking starts."}>
              <p className="text-xs font-semibold text-gray-800">{customer.name}</p>
              {canChangeCustomer && (
                <div className="relative">
                  <Input value={customerQuery} onChange={(e) => searchCustomers(e.target.value)} placeholder="Search to change customer (name, code, town)" className="h-9 text-xs md:text-xs" />
                  {customerHits.length > 0 && (
                    <div className="absolute left-0 top-full z-50 mt-1 max-h-60 w-full overflow-x-hidden overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-xl">
                      {customerHits.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setCustomer(c);
                            setCustomerHits([]);
                            setCustomerQuery("");
                          }}
                          className="block w-full border-b border-gray-50 px-3 py-2 text-left text-xs hover:bg-[#EEF3EF]"
                        >
                          <span className="block font-medium text-gray-900">{c.name}</span>
                          <span className="text-[10px] text-gray-500">{c.sapCustomerCode ?? "No SAP code"}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </Field>
            <Field label="Customer PO reference">
              <Input value={po} onChange={(e) => setPo(e.target.value)} maxLength={100} className="h-9 text-xs md:text-xs" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Order date">
                <Input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} className="h-9 text-xs md:text-xs" />
              </Field>
              <Field label="Requested delivery">
                <Input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} className="h-9 text-xs md:text-xs" />
              </Field>
            </div>
            <Field label="Delivery address">
              <Textarea value={address} onChange={(e) => setAddress(e.target.value)} maxLength={500} rows={2} className="text-xs md:text-xs" />
            </Field>
            <Field label="Internal notes">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} rows={2} className="text-xs md:text-xs" />
            </Field>
            <Field label="Reason for the change (optional)">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="h-9 text-xs md:text-xs" />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving} className="bg-[#173D2E] hover:bg-[#24543F]">
                {saving && <Loader2 className="animate-spin" />}
                Save details
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
