"use client";

import { askText } from "@/lib/ui/ask-store";
import { DispositionPanel } from "./disposition-panel";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Loader2, Truck, PackageCheck, XCircle, Send, RotateCcw, Plus, Trash2, Route } from "lucide-react";
import { TRIP_EXPENSE_CATEGORIES, TRIP_EXPENSE_LABELS, type TripExpenseCategoryValue } from "@/lib/trips/constants";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ChangeAssignmentDialog from "./change-assignment-dialog";
import { FormSelect } from "../../components/form-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CLAIM_LINE_REASON_CATEGORIES, CLAIM_LINE_REASON_CATEGORY_LABELS, type ClaimLineReasonCategory } from "@/lib/invoice-claims/validation";

/**
 * Milestone 10 (Communication Channels & Fulfilment). The dispatch/
 * delivery "island" on app/fulfilment/[id]/page.tsx, alongside
 * PickingPanel -- same split, same "re-fetch after every mutation, never
 * optimistic" convention that panel already established. Only rendered
 * once an order has an AUTHORIZED picking session (i.e. is or has been
 * READY_TO_INVOICE) -- see dispatch.ts's own eligibility check, which
 * this panel mirrors in its own empty state rather than hide entirely,
 * so staff get an honest reason rather than a missing section.
 *
 * Workflow/Navigation/Performance round, Part 1: the per-line rejection
 * reason below (submitted to DeliveryLine.rejectionReason, a plain
 * String? column -- see prisma/schema.prisma's own comment on why it
 * was never a closed enum) is now entered through this same shadcn
 * Select, offering ONLY the 8 standardised reasons from
 * lib/invoice-claims/validation.ts's CLAIM_LINE_REASON_CATEGORIES -- the
 * exact same single source of truth Invoice Claims and the Delivered
 * Orders history / Lost Sales analytics already use, never a second,
 * conflicting list. The value stored is the human-readable LABEL text
 * itself (e.g. "Price Claim"), not the enum key -- DeliveryLine.
 * rejectionReason is, and remains, a free-text column (no schema
 * change), so every existing reader of it (this panel's own dispatch
 * history, app/delivered-orders/[id]/page.tsx's physical-delivery
 * section) continues to display it verbatim with no new label lookup,
 * and every pre-existing free-text historical value (e.g. "damaged in
 * transit") is left exactly as recorded, never remapped or discarded.
 */

type FulfilmentLine = {
  orderLineId: string;
  lineNumber: number;
  originalProductDescription: string;
  requestedQuantity: string;
  sapItemCodeSnapshot: string | null;
  requestedUnitCode: string;
  authorizedFoundQuantity: string;
  dispatchedQuantity: string;
  outstandingQuantity: string;
  /** Invoiced quantity (active invoices) for this line. */
  invoicedQuantity: string;
  /** min(picked, invoiced) - dispatched: what may be dispatched right now. */
  dispatchableQuantity: string;
  /** Picked but not yet invoiced: must be invoiced before it can be dispatched. */
  awaitingInvoiceQuantity: string;
};

type DispatchSummary = {
  id: string;
  status: string;
  vehicleOrCourierReference: string | null;
  plannedDepartureAt: string | null;
  departedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  lineCount: number;
  deliveryOutcome: string | null;
  driver: { id: string; name: string } | null;
  assistant: { id: string; name: string } | null;
  secondAssistant?: { id: string; name: string } | null;
  vehicle: { id: string; registrationNumber: string } | null;
  trip: { id: string; reference: string; status: string } | null;
};

/** Milestone 17A: an open trip offered on the dispatch form (GET /api/trips/open). */
type OpenTrip = { id: string; reference: string; vehicleId: string; vehicleRegistration: string; driverId: string; driverName: string; assistantId: string; assistantName: string; secondAssistantId?: string | null; secondAssistantName?: string | null; plannedDepartureAt: string | null; stops: number; orders: number };
type AdvanceDraft = { currency: string; amount: string; purpose: TripExpenseCategoryValue; receivedBy: "driver" | "assistant" | "second" };

/** Final Operational Enhancements (spec Part 4): the registered-personnel/vehicle directory this panel's Driver/Assistant/Vehicle dropdowns are sourced from -- never free-typed. */
type PersonnelOption = { id: string; name: string; role: string; status: string };
type VehicleOption = { id: string; registrationNumber: string; status: string };

type DispatchDetailLine = { id: string; orderLineId: string; lineNumber: number; originalProductDescription: string; dispatchedQuantity: string };
/**
 * Workflow/Navigation/Performance round, Part 1: `delivery` was already
 * returned by GET /api/orders/[id]/dispatch/[dispatchId]
 * (lib/fulfilment/queries.ts's DispatchRecordDetail) but this client
 * type previously dropped it on the floor, so an already-recorded
 * delivery's per-line accepted/rejected quantities and saved rejection
 * reason had nowhere to display in this panel. Typed here now purely
 * to render the read-only view below -- no new API, no new query.
 */
type DispatchDeliveryDetail = {
  outcome: string;
  recordedAt: string;
  recipientName: string | null;
  notes: string | null;
  lines: { dispatchLineId: string; acceptedQuantity: string; rejectedQuantity: string; rejectionReason: string | null }[];
};
type DispatchDetail = {
  id: string;
  status: string;
  lines: DispatchDetailLine[];
  delivery: DispatchDeliveryDetail | null;
};

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await response.json();
    return data !== null && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-GB", { timeZone: "Africa/Harare" });
  } catch {
    return iso;
  }
}

const STATUS_BADGE: Record<string, { label: string; style: string }> = {
  PLANNED: { label: "Planned", style: "bg-gray-100 text-gray-600" },
  DEPARTED: { label: "Dispatched", style: "bg-cyan-50 text-cyan-700" },
  DELIVERED: { label: "Delivered", style: "bg-emerald-50 text-emerald-700" },
  CANCELLED: { label: "Cancelled", style: "bg-red-50 text-red-700" },
};

const OUTCOME_BADGE: Record<string, { label: string; style: string }> = {
  ACCEPTED_IN_FULL: { label: "Accepted in full", style: "bg-emerald-50 text-emerald-700" },
  PARTIALLY_REJECTED: { label: "Partially rejected", style: "bg-amber-50 text-amber-700" },
  FULLY_REJECTED: { label: "Fully rejected", style: "bg-red-50 text-red-700" },
};


/** Decimal-safe (4 dp, matching NUMERIC(18,4)) "total minus part", floored at 0, as a trimmed string. */
function balanceQuantity(total: string, part: string): string {
  const t = Math.round(Number(total) * 10000);
  const p = Math.round(Number(part) * 10000);
  if (!Number.isFinite(t) || !Number.isFinite(p)) return "0";
  const diff = Math.max(0, t - p) / 10000;
  return String(diff);
}

/** `locked`: the order is delivered / completed -- creating further dispatches is closed (read-only record). */
export default function DispatchPanel({ orderId, locked = false }: { orderId: string; locked?: boolean }) {
  const [lines, setLines] = useState<FulfilmentLine[] | null>(null);
  const [dispatches, setDispatches] = useState<DispatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Final Operational Enhancements (spec Part 3.3): registered drivers,
  // assistants and vehicles -- loaded from Settings (lib/personnel.ts /
  // lib/vehicles.ts via /api/personnel, /api/vehicles), never free-typed.
  const [drivers, setDrivers] = useState<PersonnelOption[]>([]);
  const [assistants, setAssistants] = useState<PersonnelOption[]>([]);
  const [vehicleOptions, setVehicleOptions] = useState<VehicleOption[]>([]);
  const [driverId, setDriverId] = useState("");
  const [assistantId, setAssistantId] = useState("");
  // Milestone 20: optional second assistant ("" = none).
  const [secondAssistantId, setSecondAssistantId] = useState("");
  const [vehicleId, setVehicleId] = useState("");

  // Milestone 17A: trip + cash advance, captured in the same step as the crew.
  const [openTrips, setOpenTrips] = useState<OpenTrip[]>([]);
  const [canRecordCash, setCanRecordCash] = useState(false);
  const [tripChoice, setTripChoice] = useState<string>("auto");
  const [advanceDrafts, setAdvanceDrafts] = useState<AdvanceDraft[]>([]);

  const [actioningId, setActioningId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [deliveryFormFor, setDeliveryFormFor] = useState<string | null>(null);
  const [deliveryDetail, setDeliveryDetail] = useState<DispatchDetail | null>(null);
  const [deliveryInputs, setDeliveryInputs] = useState<Record<string, { accepted: string; rejected: string; reason: string }>>({});
  const [recipientName, setRecipientName] = useState("");
  const [deliveryNotes, setDeliveryNotes] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [signatureFile, setSignatureFile] = useState<File | null>(null);
  const [submittingDelivery, setSubmittingDelivery] = useState(false);
  const [deliveryError, setDeliveryError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await fetch(`/api/orders/${orderId}/fulfilment`, { cache: "no-store" });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        setLoadError((body.message as string) ?? "Unable to load dispatch/delivery information.");
        return;
      }
      const fulfilment = body.fulfilment as { lines: FulfilmentLine[] };
      setLines(fulfilment.lines);
      setDispatches((body.dispatches as DispatchSummary[]) ?? []);
    } catch {
      setLoadError("Could not reach the server.");
    } finally {
      setLoading(false);
    }
  }

  async function loadPersonnelAndVehicles() {
    try {
      const [driversRes, assistantsRes, vehiclesRes, tripsRes] = await Promise.all([
        fetch(`/api/personnel?role=DRIVER&status=ACTIVE`, { cache: "no-store" }),
        fetch(`/api/personnel?role=DRIVER_ASSISTANT&status=ACTIVE`, { cache: "no-store" }),
        fetch(`/api/vehicles?status=ACTIVE`, { cache: "no-store" }),
        fetch(`/api/trips/open`, { cache: "no-store" }),
      ]);
      const [driversBody, assistantsBody, vehiclesBody, tripsBody] = await Promise.all([
        readJson(driversRes),
        readJson(assistantsRes),
        readJson(vehiclesRes),
        readJson(tripsRes),
      ]);
      if (tripsRes.ok && tripsBody.success) {
        setOpenTrips((tripsBody.trips as OpenTrip[]) ?? []);
        setCanRecordCash(tripsBody.canRecordCash === true);
      }
      if (driversRes.ok && driversBody.success) setDrivers((driversBody.personnel as PersonnelOption[]) ?? []);
      if (assistantsRes.ok && assistantsBody.success) setAssistants((assistantsBody.personnel as PersonnelOption[]) ?? []);
      if (vehiclesRes.ok && vehiclesBody.success) setVehicleOptions((vehiclesBody.vehicles as VehicleOption[]) ?? []);
    } catch {
      // Non-fatal: the driver/assistant/vehicle selects simply stay empty,
      // and createDispatch() below cannot succeed without a selection --
      // the user sees that failure as a normal validation error, not a
      // silent one.
    }
  }

  useEffect(() => {
    void Promise.resolve().then(() => {
      void load();
      void loadPersonnelAndVehicles();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  // Final Operational Enhancements (spec Part 3): "auto-populate dispatch
  // lines from invoiced products/quantities... instead of requiring manual
  // re-entry," while keeping "reset-to-invoice and edit-before-confirm
  // capability." The invoiced/outstanding quantity for each line is the
  // default; `quantities` holds only the user's edits away from that
  // default, so "Reset to invoice" is simply clearing those edits.
  const defaultQuantities = useMemo(() => {
    const defaults: Record<string, string> = {};
    for (const line of lines ?? []) {
      defaults[line.orderLineId] = line.dispatchableQuantity;
    }
    return defaults;
  }, [lines]);

  function effectiveQuantity(orderLineId: string): string {
    return quantities[orderLineId] ?? defaultQuantities[orderLineId] ?? "";
  }

  function resetToInvoice() {
    setQuantities({});
  }

  async function createDispatch() {
    if (!lines) return;
    const requestLines = lines
      .map((line) => ({ orderLineId: line.orderLineId, quantity: effectiveQuantity(line.orderLineId).trim() }))
      .filter((line) => line.quantity && Number(line.quantity) > 0);

    if (requestLines.length === 0) {
      setCreateError("Enter a quantity greater than zero for at least one line.");
      return;
    }
    if (!driverId || !assistantId || !vehicleId) {
      setCreateError("A driver, driver's assistant, and vehicle are all required to confirm a dispatch.");
      return;
    }
    const advances = advanceDrafts
      .filter((a) => a.amount.trim() !== "")
      .map((a) => ({ currency: a.currency.trim().toUpperCase(), amount: a.amount.trim(), purpose: a.purpose, receivedById: a.receivedBy === "driver" ? driverId : a.receivedBy === "second" ? secondAssistantId : assistantId }));
    if (advances.some((a, i) => !a.receivedById && advanceDrafts.filter((d) => d.amount.trim() !== "")[i]?.receivedBy === "second")) {
      setCreateError("Choose the second assistant before handing cash to them.");
      return;
    }
    if (advances.some((a) => !/^[A-Z]{3}$/.test(a.currency) || !(Number(a.amount) > 0))) {
      setCreateError("Each cash advance line needs a three-letter currency (e.g. USD) and an amount above zero.");
      return;
    }
    const trip = tripChoice === "auto" ? undefined : tripChoice === "new" ? { mode: "new" } : { mode: "existing", tripId: tripChoice };

    setCreating(true);
    setCreateError(null);
    try {
      const response = await fetch(`/api/orders/${orderId}/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lines: requestLines, driverId, assistantId, secondAssistantId: secondAssistantId || undefined, vehicleId, trip, advances: advances.length > 0 ? advances : undefined }),
      });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        const message = (body.message as string) ?? "Unable to create this dispatch.";
        setCreateError(message);
        toast.error("Dispatch not created", { description: message });
        return;
      }
      const createdTrip = body.trip as { reference: string; created: boolean } | undefined;
      const approvals = (body.approvalRequests as { currency: string }[] | undefined) ?? [];
      toast.success("Dispatch created", {
        description: `${createdTrip ? `${createdTrip.created ? "New trip" : "Added to trip"} ${createdTrip.reference}. ` : ""}${approvals.length > 0 ? `Cash advance in ${approvals.map((a) => a.currency).join(", ")} is awaiting approval and is not issued yet.` : advances.length > 0 ? "Cash advance recorded." : ""}`.trim(),
      });
      setQuantities({});
      setDriverId("");
      setAssistantId("");
      setSecondAssistantId("");
      setVehicleId("");
      setTripChoice("auto");
      setAdvanceDrafts([]);
      await loadPersonnelAndVehicles();
      await load();
    } catch {
      setCreateError("Could not reach the server.");
      toast.error("Dispatch not created", { description: "Could not reach the server." });
    } finally {
      setCreating(false);
    }
  }

  async function departDispatch(dispatchId: string) {
    setActioningId(dispatchId);
    setActionError(null);
    try {
      const response = await fetch(`/api/orders/${orderId}/dispatch/${dispatchId}/depart`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        const message = (body.message as string) ?? "Unable to mark this dispatch as departed.";
        setActionError(message);
        toast.error("Dispatch not updated", { description: message });
        return;
      }
      toast.success("Dispatch departed", { description: "The dispatch has been marked as departed." });
      await load();
    } catch {
      setActionError("Could not reach the server.");
      toast.error("Dispatch not updated", { description: "Could not reach the server." });
    } finally {
      setActioningId(null);
    }
  }

  async function cancelDispatch(dispatchId: string) {
    const reason = await askText({ title: "Cancel this dispatch?", confirmLabel: "Cancel dispatch", destructive: true, input: { label: "Reason" } });
    if (!reason) return;

    setActioningId(dispatchId);
    setActionError(null);
    try {
      const response = await fetch(`/api/orders/${orderId}/dispatch/${dispatchId}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason }),
      });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        const message = (body.message as string) ?? "Unable to cancel this dispatch.";
        setActionError(message);
        toast.error("Dispatch not cancelled", { description: message });
        return;
      }
      toast.success("Dispatch cancelled");
      await load();
    } catch {
      setActionError("Could not reach the server.");
      toast.error("Dispatch not cancelled", { description: "Could not reach the server." });
    } finally {
      setActioningId(null);
    }
  }

  async function openDeliveryForm(dispatchId: string) {
    setDeliveryError(null);
    setDeliveryFormFor(dispatchId);
    setDeliveryDetail(null);
    setRecipientName("");
    setDeliveryNotes("");
    setPhotoFile(null);
    setSignatureFile(null);
    try {
      const response = await fetch(`/api/orders/${orderId}/dispatch/${dispatchId}`, { cache: "no-store" });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        setDeliveryError((body.message as string) ?? "Unable to load this dispatch's lines.");
        return;
      }
      const detail = body.dispatch as DispatchDetail;
      setDeliveryDetail(detail);
      const nextInputs: Record<string, { accepted: string; rejected: string; reason: string }> = {};
      for (const line of detail.lines) {
        nextInputs[line.id] = { accepted: line.dispatchedQuantity, rejected: "0", reason: "" };
      }
      setDeliveryInputs(nextInputs);
    } catch {
      setDeliveryError("Could not reach the server.");
    }
  }

  async function submitDelivery() {
    if (!deliveryDetail) return;
    const payloadLines = deliveryDetail.lines.map((line) => {
      const input = deliveryInputs[line.id] ?? { accepted: line.dispatchedQuantity, rejected: "0", reason: "" };
      return {
        dispatchLineId: line.id,
        acceptedQuantity: input.accepted.trim() || "0",
        rejectedQuantity: input.rejected.trim() || "0",
        rejectionReason: input.reason.trim() || undefined,
      };
    });

    for (const line of deliveryDetail.lines) {
      const input = deliveryInputs[line.id];
      if (!input) continue;
      const rejected = Number(input.rejected.trim() || "0");
      if (rejected > 0 && !input.reason.trim()) {
        setDeliveryError(`Line #${line.lineNumber}: select a claim reason for the rejected quantity.`);
        return;
      }
      if (!(rejected > 0) && input.reason.trim()) {
        setDeliveryError(`Line #${line.lineNumber}: a claim reason needs a rejected quantity above 0.`);
        return;
      }
    }

    setSubmittingDelivery(true);
    setDeliveryError(null);
    try {
      const formData = new FormData();
      formData.set(
        "payload",
        JSON.stringify({
          lines: payloadLines,
          recipientName: recipientName.trim() || undefined,
          notes: deliveryNotes.trim() || undefined,
        })
      );
      if (photoFile) formData.set("proofPhoto", photoFile);
      if (signatureFile) formData.set("proofSignature", signatureFile);

      const response = await fetch(`/api/orders/${orderId}/dispatch/${deliveryDetail.id}/delivery`, {
        method: "POST",
        body: formData,
      });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        const message = (body.message as string) ?? "Unable to record this delivery outcome.";
        setDeliveryError(message);
        toast.error("Delivery not recorded", { description: message });
        return;
      }
      const createdClaim = body.claim as { claimReference: string; lineCount: number } | null | undefined;
      toast.success("Delivery recorded", {
        description: createdClaim
          ? `Saved. Claim ${createdClaim.claimReference} was created for ${createdClaim.lineCount} rejected product${createdClaim.lineCount === 1 ? "" : "s"}.`
          : "The delivery outcome has been saved to the order's history.",
      });
      setDeliveryFormFor(null);
      setDeliveryDetail(null);
      await load();
    } catch {
      setDeliveryError("Could not reach the server.");
      toast.error("Delivery not recorded", { description: "Could not reach the server." });
    } finally {
      setSubmittingDelivery(false);
    }
  }

  if (loading && !lines) {
    return (
      <section className="flex items-center justify-center rounded-xl border border-[#E8EBE6] bg-white p-12">
        <Loader2 size={20} className="animate-spin text-gray-500" />
      </section>
    );
  }

  if (loadError) {
    return (
      <section className="rounded-xl border border-[#E8EBE6] bg-white p-6">
        <p className="text-xs text-[#9B3B3B]">{loadError}</p>
      </section>
    );
  }

  const dispatchableLines = locked ? [] : (lines ?? []).filter((line) => Number(line.dispatchableQuantity) > 0);
  // Picked goods that have not been invoiced yet: they cannot be dispatched until the order (or line) is invoiced.
  const awaitingInvoiceLines = locked ? [] : (lines ?? []).filter((line) => Number(line.awaitingInvoiceQuantity) > 0);

  return (
    <section className="space-y-4">
      <div className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white">
        <div className="p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-[15px] font-bold text-[#17251E]">Dispatch</h2>
              <p className="mt-1 text-xs text-gray-500">
                Only invoiced goods can be dispatched. Lines are pre-filled with the invoiced quantity that has not
                been dispatched yet. Edit a line if the actual quantity to dispatch now differs, or reset it back
                to the invoiced amount.
              </p>
            </div>
            {dispatchableLines.length > 0 && (
              <Button variant="outline" size="xs"
                type="button"
                onClick={resetToInvoice}
              >
                <RotateCcw size={12} /> Reset to invoice
              </Button>
            )}
          </div>
        </div>

        {awaitingInvoiceLines.length > 0 && (
          <div className="mx-6 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
            <span>
              {awaitingInvoiceLines.length} line{awaitingInvoiceLines.length === 1 ? " is" : "s are"} not invoiced yet
              ({awaitingInvoiceLines.map((line) => `#${line.lineNumber}: ${line.awaitingInvoiceQuantity}`).join(", ")}). Goods must be invoiced before they are dispatched.
            </span>
            <a href={`/invoice-reconciliation/uploads?orderId=${orderId}`} className="rounded-md bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700">
              Upload SAP invoice
            </a>
          </div>
        )}

        {dispatchableLines.length === 0 ? (
          <p className="px-6 pb-6 text-xs text-gray-500">
            {locked
              ? "This order has been delivered. Dispatch is closed and the record is read-only."
              : awaitingInvoiceLines.length > 0
              ? "Nothing is invoiced and ready to dispatch yet."
              : "Nothing outstanding to dispatch for this order right now."}
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-y border-gray-100 bg-gray-50/70">
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">#</th>
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Code</th>
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Product</th>
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">UOM</th>
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Invoiced, not dispatched</th>
                    <th className="px-6 py-3 text-[10px] font-semibold uppercase tracking-wider text-gray-500">Dispatch now</th>
                  </tr>
                </thead>
                <tbody>
                  {dispatchableLines.map((line) => (
                    <tr key={line.orderLineId} className="border-b border-gray-50">
                      <td className="whitespace-nowrap px-6 py-4 text-xs text-gray-500">{line.lineNumber}</td>
                      <td className="whitespace-nowrap px-6 py-4 text-xs text-gray-500">{line.sapItemCodeSnapshot ?? "—"}</td>
                      <td className="px-6 py-4 text-xs font-medium text-gray-700">{line.originalProductDescription}</td>
                      <td className="whitespace-nowrap px-6 py-4 text-xs text-gray-500">{line.requestedUnitCode}</td>
                      <td className="whitespace-nowrap px-6 py-4 text-xs text-gray-600">{line.dispatchableQuantity}</td>
                      <td className="px-6 py-4">
                        <Input
                          type="text"
                          inputMode="decimal"
                          value={effectiveQuantity(line.orderLineId)}
                          onChange={(e) => setQuantities((prev) => ({ ...prev, [line.orderLineId]: e.target.value }))}
                          placeholder="0"
                         className="w-24 h-8 text-xs md:text-xs" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="border-t border-gray-100 p-6">
              <p className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                Driver, assistant &amp; vehicle (required to confirm dispatch)
              </p>
              <div className="flex flex-wrap gap-2">
                <FormSelect
                  value={driverId}
                  onValueChange={setDriverId}
                  options={[{ value: "", label: "Select driver…" }, ...drivers.map((option) => ({ value: option.id, label: option.name }))]}
                  className="h-9 w-56 text-xs"
                />
                <FormSelect
                  value={assistantId}
                  onValueChange={setAssistantId}
                  options={[{ value: "", label: "Select driver's assistant…" }, ...assistants.map((option) => ({ value: option.id, label: option.name }))]}
                  className="h-9 w-56 text-xs"
                />
                <FormSelect
                  value={secondAssistantId}
                  onValueChange={setSecondAssistantId}
                  options={[{ value: "", label: "Second assistant (optional)" }, ...assistants.filter((option) => option.id !== assistantId).map((option) => ({ value: option.id, label: option.name }))]}
                  className="h-9 w-56 text-xs"
                  aria-label="Second assistant"
                />
                <FormSelect
                  value={vehicleId}
                  onValueChange={setVehicleId}
                  options={[{ value: "", label: "Select vehicle…" }, ...vehicleOptions.map((option) => ({ value: option.id, label: option.registrationNumber }))]}
                  className="h-9 w-56 text-xs"
                />
              </div>
              <TripAndAdvanceFields
                openTrips={openTrips}
                driverId={driverId}
                assistantId={assistantId}
                secondAssistantId={secondAssistantId}
                vehicleId={vehicleId}
                tripChoice={tripChoice}
                onTripChoice={setTripChoice}
                canRecordCash={canRecordCash}
                advanceDrafts={advanceDrafts}
                onAdvanceDrafts={setAdvanceDrafts}
              />
              {(drivers.length === 0 || assistants.length === 0 || vehicleOptions.length === 0) && (
                <p className="mt-2 text-[11px] text-gray-500">
                  No registered {drivers.length === 0 ? "drivers" : assistants.length === 0 ? "assistants" : "vehicles"} found --
                  add them under Settings &rsaquo; Personnel &amp; Vehicles first.
                </p>
              )}
            </div>
            <div className="p-6">
              {createError && <p className="mb-3 text-[11px] text-[#9B3B3B]">{createError}</p>}
              <Button
                type="button"
                onClick={() => void createDispatch()}
                disabled={creating} className="bg-[#173D2E] hover:bg-[#122E23]">
                {creating ? <Loader2 size={14} className="animate-spin" /> : <Truck size={14} />}
                Create dispatch
              </Button>
            </div>
          </>
        )}
      </div>

      {dispatches.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-[#E8EBE6] bg-white">
          <div className="p-6">
            <h2 className="text-[15px] font-bold text-[#17251E]">Dispatch history</h2>
          </div>
          {actionError && <p className="px-6 pb-3 text-[11px] text-[#9B3B3B]">{actionError}</p>}
          <div className="divide-y divide-gray-50">
            {dispatches.map((dispatch) => {
              const badge = STATUS_BADGE[dispatch.status] ?? { label: dispatch.status, style: "bg-gray-100 text-gray-500" };
              const outcomeBadge = dispatch.deliveryOutcome ? OUTCOME_BADGE[dispatch.deliveryOutcome] : null;
              return (
                <div key={dispatch.id} className="p-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${badge.style}`}>{badge.label}</span>
                        {outcomeBadge && (
                          <span className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${outcomeBadge.style}`}>{outcomeBadge.label}</span>
                        )}
                        <span className="text-xs text-gray-500">
                          {dispatch.lineCount} line{dispatch.lineCount === 1 ? "" : "s"}
                          {dispatch.vehicleOrCourierReference ? ` · ${dispatch.vehicleOrCourierReference}` : ""}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-gray-500">
                        Created {formatDateTime(dispatch.createdAt)}
                        {dispatch.departedAt ? ` · Departed ${formatDateTime(dispatch.departedAt)}` : ""}
                        {dispatch.cancelledAt ? ` · Cancelled ${formatDateTime(dispatch.cancelledAt)}` : ""}
                      </p>
                      {dispatch.trip && (
                        <p className="mt-1 text-[11px] text-gray-500">
                          On trip{" "}
                          <Link href={`/trips/${dispatch.trip.id}`} className="font-semibold text-[#173D2E] hover:underline">
                            {dispatch.trip.reference}
                          </Link>
                          {dispatch.status === "PLANNED" ? " -- the trip departs as one, from the trip page." : ""}
                        </p>
                      )}
                      {(dispatch.driver || dispatch.assistant || dispatch.vehicle) && (
                        <p className="mt-1 text-[11px] text-gray-500">
                          {dispatch.driver ? `Driver: ${dispatch.driver.name}` : "Driver: —"}
                          {" · "}
                          {dispatch.assistant ? `${dispatch.secondAssistant ? "Assistants" : "Assistant"}: ${[dispatch.assistant.name, dispatch.secondAssistant?.name].filter(Boolean).join(" & ")}` : "Assistant: —"}
                          {" · "}
                          {dispatch.vehicle ? `Vehicle: ${dispatch.vehicle.registrationNumber}` : "Vehicle: —"}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {(dispatch.status === "PLANNED" || dispatch.status === "DEPARTED") && !dispatch.trip && (
                        <ChangeAssignmentDialog
                          orderId={orderId}
                          dispatchId={dispatch.id}
                          current={{
                            driverId: dispatch.driver?.id ?? null,
                            assistantId: dispatch.assistant?.id ?? null,
                            vehicleId: dispatch.vehicle?.id ?? null,
                          }}
                          drivers={drivers}
                          assistants={assistants}
                          vehicles={vehicleOptions}
                          onChanged={() => void load()}
                        />
                      )}
                      {dispatch.trip && (dispatch.status === "PLANNED" || dispatch.status === "DEPARTED") && (
                        <Button asChild variant="outline" size="xs">
                          <Link href={`/trips/${dispatch.trip.id}`}>
                            <Route size={12} /> {dispatch.status === "PLANNED" ? "Depart / crew on trip" : "Open trip"}
                          </Link>
                        </Button>
                      )}
                      {dispatch.status === "PLANNED" && (
                        <>
                          {!dispatch.trip && <Button variant="outline" size="xs"
                            type="button"
                            onClick={() => void departDispatch(dispatch.id)}
                            disabled={actioningId === dispatch.id}
                            
                          >
                            <Send size={12} /> Mark departed
                          </Button>}
                          <Button variant="outline" size="xs"
                            type="button"
                            onClick={() => void cancelDispatch(dispatch.id)}
                            disabled={actioningId === dispatch.id} className="text-[#9B3B3B] hover:bg-red-50">
                            <XCircle size={12} /> Cancel
                          </Button>
                        </>
                      )}
                      {dispatch.status === "DEPARTED" && (
                        <Button variant="outline" size="xs"
                          type="button"
                          onClick={() => void openDeliveryForm(dispatch.id)}
                          
                        >
                          <PackageCheck size={12} /> Record delivery
                        </Button>
                      )}
                      {dispatch.deliveryOutcome && (
                        <Button variant="outline" size="xs"
                          type="button"
                          onClick={() => void openDeliveryForm(dispatch.id)}
                          
                        >
                          <PackageCheck size={12} /> View delivery detail
                        </Button>
                      )}
                    </div>
                  </div>

                  {deliveryFormFor === dispatch.id && (
                    <div className="mt-4 rounded-lg border border-gray-100 bg-gray-50/60 p-4">
                      {!deliveryDetail ? (
                        <Loader2 size={16} className="animate-spin text-gray-500" />
                      ) : deliveryDetail.delivery ? (
                        /* Workflow/Navigation/Performance round, Part 1: read-only view of an
                           ALREADY-recorded delivery -- the saved reason (and every other
                           field) displayed exactly as it was recorded, never re-editable
                           here (recordDelivery is a one-time action; see lib/fulfilment/
                           delivery.ts). */
                        <div className="space-y-2 text-xs">
                          <p className="font-semibold text-gray-700">
                            Recorded {formatDateTime(deliveryDetail.delivery.recordedAt)}
                            {deliveryDetail.delivery.recipientName ? ` · received by ${deliveryDetail.delivery.recipientName}` : ""}
                          </p>
                          <div className="divide-y divide-gray-100 rounded-lg border border-gray-100 bg-white">
                            {deliveryDetail.delivery.lines.map((deliveryLine) => {
                              const line = deliveryDetail.lines.find((l) => l.id === deliveryLine.dispatchLineId);
                              const rejected = Number(deliveryLine.rejectedQuantity);
                              return (
                                <div key={deliveryLine.dispatchLineId} className="flex flex-wrap items-center gap-2 p-2.5">
                                  <span className="w-56 font-medium text-gray-700">
                                    {line ? `#${line.lineNumber} ${line.originalProductDescription}` : "—"}
                                  </span>
                                  <span className="text-gray-500">Accepted: {deliveryLine.acceptedQuantity}</span>
                                  <span className={rejected > 0 ? "font-semibold text-amber-700" : "text-gray-500"}>
                                    Rejected: {deliveryLine.rejectedQuantity}
                                  </span>
                                  {rejected > 0 && (
                                    <Badge variant="outline" className="border-amber-200 bg-amber-50 text-[10px] font-semibold text-amber-700">
                                      {deliveryLine.rejectionReason ?? "Not Available"}
                                    </Badge>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          {deliveryDetail.delivery.notes && <p className="text-gray-500">Notes: {deliveryDetail.delivery.notes}</p>}
                          {deliveryDetail.delivery.lines.some((l) => Number(l.rejectedQuantity) > 0) && <DispositionPanel orderId={orderId} dispatchId={deliveryDetail.id} />}
                          <Button variant="outline" size="xs"
                            type="button"
                            onClick={() => setDeliveryFormFor(null)}
                            
                          >
                            Close
                          </Button>
                        </div>
                      ) : (
                        <div className="space-y-3">
                          {deliveryDetail.lines.map((line) => {
                            const input = deliveryInputs[line.id] ?? { accepted: line.dispatchedQuantity, rejected: "0", reason: "" };
                            return (
                              <div key={line.id} className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="w-56 font-medium text-gray-700">
                                  #{line.lineNumber} {line.originalProductDescription} ({line.dispatchedQuantity})
                                </span>
                                <Label className="text-[10px] text-gray-500">
                                  Accepted
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    value={input.accepted}
                                    onChange={(e) =>
                                      setDeliveryInputs((prev) => {
                                        const rejected = balanceQuantity(line.dispatchedQuantity, e.target.value);
                                        return { ...prev, [line.id]: { accepted: e.target.value, rejected, reason: Number(rejected) > 0 ? input.reason : "" } };
                                      })
                                    }
                                   className="ml-1 w-20 h-8 text-xs md:text-xs" />
                                </Label>
                                <Label className="text-[10px] text-gray-500">
                                  Rejected
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    value={input.rejected}
                                    onChange={(e) =>
                                      setDeliveryInputs((prev) => {
                                        const accepted = balanceQuantity(line.dispatchedQuantity, e.target.value);
                                        return { ...prev, [line.id]: { accepted, rejected: e.target.value, reason: Number(e.target.value) > 0 ? input.reason : "" } };
                                      })
                                    }
                                   className="ml-1 w-20 h-8 text-xs md:text-xs" />
                                </Label>
                                <Select
                                  value={input.reason || undefined}
                                  onValueChange={(value: string) =>
                                    setDeliveryInputs((prev) => {
                                      // Choosing a claim reason means the product is rejected/returned. If no rejected
                                      // quantity was entered yet, start from the whole line (editable) so the reason can
                                      // never be left beside "Rejected 0".
                                      const noRejected = !(Number(input.rejected) > 0);
                                      return {
                                        ...prev,
                                        [line.id]: noRejected
                                          ? { accepted: "0", rejected: line.dispatchedQuantity, reason: value }
                                          : { ...input, reason: value },
                                      };
                                    })
                                  }
                                >
                                  <SelectTrigger size="sm" className="h-auto w-48 rounded-lg border-gray-200 px-2 py-1 text-xs">
                                    <SelectValue placeholder="Select claim reason" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {CLAIM_LINE_REASON_CATEGORIES.map((category: ClaimLineReasonCategory) => (
                                      <SelectItem key={category} value={CLAIM_LINE_REASON_CATEGORY_LABELS[category]}>
                                        {CLAIM_LINE_REASON_CATEGORY_LABELS[category]}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            );
                          })}

                          <div className="flex flex-wrap gap-2 pt-2">
                            <Input
                              type="text"
                              value={recipientName}
                              onChange={(e) => setRecipientName(e.target.value)}
                              placeholder="Recipient name (optional)"
                             className="w-56 h-8 text-xs md:text-xs" />
                            <Input
                              type="text"
                              value={deliveryNotes}
                              onChange={(e) => setDeliveryNotes(e.target.value)}
                              placeholder="Notes (optional)"
                             className="w-56 h-8 text-xs md:text-xs" />
                          </div>
                          <div className="flex flex-wrap gap-4 pt-1 text-[11px] text-gray-500">
                            <Label className="flex items-center gap-2">
                              Proof photo:
                              <Input type="file" accept="image/*" onChange={(e) => setPhotoFile(e.target.files?.[0] ?? null)}  />
                            </Label>
                            <Label className="flex items-center gap-2">
                              Signature:
                              <Input type="file" accept="image/*" onChange={(e) => setSignatureFile(e.target.files?.[0] ?? null)}  />
                            </Label>
                          </div>

                          {deliveryError && <p className="text-[11px] text-[#9B3B3B]">{deliveryError}</p>}

                          <div className="flex items-center gap-2 pt-1">
                            <Button
                              type="button"
                              onClick={() => void submitDelivery()}
                              disabled={submittingDelivery} className="bg-[#173D2E] hover:bg-[#122E23]">
                              {submittingDelivery ? <Loader2 size={14} className="animate-spin" /> : <PackageCheck size={14} />}
                              Submit delivery outcome
                            </Button>
                            <Button variant="outline" size="sm"
                              type="button"
                              onClick={() => setDeliveryFormFor(null)}
                              
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Milestone 17A: trip choice and cash advance on the dispatch form. The trip
 * list only offers trips with the SAME vehicle, driver and assistant (the
 * server refuses anything else); "Automatic" joins that open trip when there
 * is one, otherwise opens a new trip. Cash lines show only to users allowed
 * to handle trip cash; the server checks again.
 */
function TripAndAdvanceFields({
  openTrips,
  driverId,
  assistantId,
  secondAssistantId,
  vehicleId,
  tripChoice,
  onTripChoice,
  canRecordCash,
  advanceDrafts,
  onAdvanceDrafts,
}: {
  openTrips: OpenTrip[];
  driverId: string;
  assistantId: string;
  secondAssistantId: string;
  vehicleId: string;
  tripChoice: string;
  onTripChoice: (value: string) => void;
  canRecordCash: boolean;
  advanceDrafts: AdvanceDraft[];
  onAdvanceDrafts: (drafts: AdvanceDraft[]) => void;
}) {
  const matching = openTrips.filter((t) => t.vehicleId === vehicleId && t.driverId === driverId);
  const crewMatch = matching.find((t) => t.assistantId === assistantId && (t.secondAssistantId ?? "") === secondAssistantId) ?? null;
  const crewReady = Boolean(driverId && assistantId && vehicleId);
  const choiceStillValid = tripChoice === "auto" || tripChoice === "new" || matching.some((t) => t.id === tripChoice);
  const effectiveChoice = choiceStillValid ? tripChoice : "auto";
  const options = [
    { value: "auto", label: crewMatch ? `Automatic: add to open trip ${crewMatch.reference}` : "Automatic: start a new trip" },
    ...matching.map((t) => ({
      value: t.id,
      label: `Add to ${t.reference} · ${t.orders} order(s), ${t.stops} drop(s)${t.assistantId !== assistantId || (t.secondAssistantId ?? "") !== secondAssistantId ? ` · assistants are ${[t.assistantName, t.secondAssistantName].filter(Boolean).join(" & ")}` : ""}`,
    })),
    { value: "new", label: "New trip" },
  ];
  const update = (index: number, patch: Partial<AdvanceDraft>) => onAdvanceDrafts(advanceDrafts.map((d, i) => (i === index ? { ...d, ...patch } : d)));

  return (
    <div className="mt-4 space-y-3 rounded-lg border border-gray-100 bg-gray-50/60 p-4">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Trip</p>
        <FormSelect value={effectiveChoice} onValueChange={onTripChoice} options={options} className="mt-1 h-9 w-full max-w-xl text-xs" />
        <p className="mt-1 text-[11px] text-gray-500">
          {!crewReady
            ? "Choose the driver, assistant and vehicle first; open trips for that truck and driver appear here."
            : matching.length > 0
              ? "One open trip per truck and driver: a new trip can start once the open one has departed or been cancelled."
              : "No open trip for this truck and driver -- a new trip will be started."}
        </p>
      </div>
      {canRecordCash ? (
        <div>
          <div className="flex items-center justify-between">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Cash advance handed to the crew (optional)</p>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!crewReady || advanceDrafts.length >= 10}
              onClick={() => onAdvanceDrafts([...advanceDrafts, { currency: advanceDrafts.at(-1)?.currency ?? "", amount: "", purpose: "FUEL", receivedBy: "driver" }])}
            >
              <Plus size={12} /> Add cash line
            </Button>
          </div>
          {advanceDrafts.length === 0 ? (
            <p className="mt-1 text-[11px] text-gray-500">No cash recorded. Cash can also be added later on the trip page, before it is settled.</p>
          ) : (
            <div className="mt-2 space-y-2">
              {advanceDrafts.map((draft, index) => (
                <div key={index} className="flex flex-wrap items-end gap-2">
                  <label className="text-[11px] text-gray-500">
                    Currency
                    <Input value={draft.currency} maxLength={3} placeholder="USD" onChange={(e) => update(index, { currency: e.target.value.toUpperCase() })} className="mt-1 h-8 w-20 text-xs uppercase" />
                  </label>
                  <label className="text-[11px] text-gray-500">
                    Amount
                    <Input value={draft.amount} inputMode="decimal" placeholder="0.00" onChange={(e) => update(index, { amount: e.target.value })} className="mt-1 h-8 w-28 text-xs" />
                  </label>
                  <label className="text-[11px] text-gray-500">
                    For
                    <FormSelect value={draft.purpose} onValueChange={(v) => update(index, { purpose: v as TripExpenseCategoryValue })} options={TRIP_EXPENSE_CATEGORIES.map((c) => ({ value: c, label: TRIP_EXPENSE_LABELS[c] }))} className="mt-1 h-8 w-44 text-xs" />
                  </label>
                  <label className="text-[11px] text-gray-500">
                    Handed to
                    <FormSelect value={draft.receivedBy} onValueChange={(v) => update(index, { receivedBy: v as "driver" | "assistant" | "second" })} options={[{ value: "driver", label: "Driver" }, { value: "assistant", label: "Assistant" }, ...(secondAssistantId ? [{ value: "second", label: "Second assistant" }] : [])]} className="mt-1 h-8 w-32 text-xs" />
                  </label>
                  <Button type="button" variant="outline" size="xs" onClick={() => onAdvanceDrafts(advanceDrafts.filter((_, i) => i !== index))} className="text-[#9B3B3B]" aria-label="Remove cash line">
                    <Trash2 size={12} />
                  </Button>
                </div>
              ))}
              <p className="text-[11px] text-gray-500">Totals stay per currency. An amount above an approval policy&apos;s limit waits for approval and is not counted as issued until approved.</p>
            </div>
          )}
        </div>
      ) : (
        <p className="text-[11px] text-gray-500">Cash advances are recorded by a manager or a user allowed to handle trip cash, on the trip page.</p>
      )}
    </div>
  );
}
