"use client";

/**
 * Small in-page dialogs for the New Order form, so an operator working
 * through a PO never has to leave the page (and lose the lines already
 * read) to add a missing customer or catalogue item.
 *
 * Both post to the existing/primary endpoints (POST /api/customers,
 * POST /api/products); server-side validation and permissions decide.
 */
import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";

export type QuickCustomerDraft = {
  name: string;
  sapCustomerCode: string;
  phone: string;
  addressLine1: string;
  city: string;
};

export type CreatedCustomer = { id: string; name: string; sapCustomerCode: string | null };
export type CreatedProduct = { id: string; sapItemCode: string; itemName: string; unitOfMeasure: string | null };

type FieldErrors = Record<string, string>;

function Field(props: { id: string; label: string; value: string; onChange: (v: string) => void; error?: string; placeholder?: string; required?: boolean; maxLength?: number }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={props.id} className="text-[11px] font-semibold text-gray-600">
        {props.label}
        {props.required ? " *" : ""}
      </Label>
      <Input
        id={props.id}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        maxLength={props.maxLength}
        aria-invalid={props.error ? true : undefined}
        className="h-9 text-xs md:text-xs"
      />
      {props.error && <p className="text-[11px] text-red-600">{props.error}</p>}
    </div>
  );
}

/** Split "NO 750 RAKWAY AVENUE, BINDURA" into street + town for the location fields. */
export function splitAddress(address: string | null | undefined): { addressLine1: string; city: string } {
  const parts = (address ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length <= 1) return { addressLine1: parts[0] ?? "", city: "" };
  return { addressLine1: parts.slice(0, -1).join(", "), city: parts[parts.length - 1]! };
}

export function QuickCreateCustomerDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: QuickCustomerDraft;
  onCreated: (customer: CreatedCustomer) => void;
}) {
  const [draft, setDraft] = useState<QuickCustomerDraft>(props.initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setErrors({});
    setMessage(null);
    if (!draft.name.trim()) {
      setErrors({ name: "Customer name is required." });
      return;
    }
    const hasLocation = draft.addressLine1.trim() !== "";
    setSaving(true);
    try {
      const response = await fetch("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: draft.name.trim(),
          sapCustomerCode: draft.sapCustomerCode.trim() || null,
          phone: draft.phone.trim() || null,
          ...(hasLocation
            ? { location: { label: draft.city.trim() || "Delivery", addressLine1: draft.addressLine1.trim(), city: draft.city.trim() || null } }
            : {}),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success || !data.customer) {
        const fe: FieldErrors = {};
        for (const [key, value] of Object.entries((data.fieldErrors ?? {}) as Record<string, string>)) {
          fe[key.replace(/^location\./, "")] = value;
        }
        setErrors(fe);
        setMessage(data.message ?? "Unable to create the customer.");
        return;
      }
      props.onCreated({ id: data.customer.id, name: data.customer.name, sapCustomerCode: data.customer.sapCustomerCode ?? null });
      props.onOpenChange(false);
    } catch {
      setMessage("Could not reach the server. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const set = (key: keyof QuickCustomerDraft) => (value: string) => setDraft((d) => ({ ...d, [key]: value }));

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle className="text-base">New customer from this PO</DialogTitle>
            <DialogDescription className="text-xs">
              Pre-filled from the PO&apos;s Deliver To block. Use the full trading name (e.g. &ldquo;TM Supermarkets (Pvt) Ltd - Bindura&rdquo;) and
              the customer code used in SAP, so invoices hand over correctly.
            </DialogDescription>
          </DialogHeader>
          {message && (
            <Alert variant="destructive">
              <AlertDescription className="text-xs">{message}</AlertDescription>
            </Alert>
          )}
          <Field id="qc-name" label="Customer name" required value={draft.name} onChange={set("name")} error={errors.name} maxLength={200} />
          <Field id="qc-sap" label="SAP customer code" value={draft.sapCustomerCode} onChange={set("sapCustomerCode")} error={errors.sapCustomerCode} placeholder="e.g. HREC670" maxLength={40} />
          <Field id="qc-phone" label="Phone" value={draft.phone} onChange={set("phone")} error={errors.phone} maxLength={30} />
          <Field id="qc-address" label="Delivery address" value={draft.addressLine1} onChange={set("addressLine1")} error={errors.addressLine1} maxLength={200} />
          <Field id="qc-city" label="Town / city" value={draft.city} onChange={set("city")} error={errors.city} maxLength={80} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving} className="bg-[#173D2E] hover:bg-[#24543F]">
              {saving && <Loader2 className="animate-spin" />}
              Create &amp; use customer
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function QuickCreateProductDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialName: string;
  initialUnit: string;
  onCreated: (product: CreatedProduct) => void;
}) {
  const [sapItemCode, setSapItemCode] = useState("");
  const [itemName, setItemName] = useState(props.initialName);
  const [unit, setUnit] = useState(props.initialUnit);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setErrors({});
    setMessage(null);
    setSaving(true);
    try {
      const response = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sapItemCode: sapItemCode.trim(), itemName: itemName.trim(), unitOfMeasure: unit.trim() || undefined }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success || !data.product) {
        setErrors((data.fieldErrors ?? {}) as FieldErrors);
        setMessage(response.status === 403 ? "Only a sales manager or administrator can add catalogue items." : (data.message ?? "Unable to add the product."));
        return;
      }
      props.onCreated(data.product as CreatedProduct);
      props.onOpenChange(false);
    } catch {
      setMessage("Could not reach the server. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={submit} className="space-y-3">
          <DialogHeader>
            <DialogTitle className="text-base">Add catalogue item</DialogTitle>
            <DialogDescription className="text-xs">
              For an item that exists in SAP but is not in the catalogue yet. Use the exact SAP item code.
            </DialogDescription>
          </DialogHeader>
          {message && (
            <Alert variant="destructive">
              <AlertDescription className="text-xs">{message}</AlertDescription>
            </Alert>
          )}
          <Field id="qp-code" label="SAP item code" required value={sapItemCode} onChange={setSapItemCode} error={errors.sapItemCode} maxLength={40} />
          <Field id="qp-name" label="Item name" required value={itemName} onChange={setItemName} error={errors.itemName} maxLength={200} />
          <Field id="qp-unit" label="Unit (KG, EA, PNT...)" value={unit} onChange={(v) => setUnit(v.toUpperCase())} error={errors.unitOfMeasure} maxLength={20} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving} className="bg-[#173D2E] hover:bg-[#24543F]">
              {saving && <Loader2 className="animate-spin" />}
              Add &amp; use
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
