"use client";

import { additionPo } from "@/lib/invoice-documents/reference";
import { Trail } from "@/components/system/trail";
import { Fragment, useEffect, useRef, useState, type FormEvent } from "react";
import { costAbovePrice, costUnitMatches, totalCost, unitCostFromTotal } from "@/lib/costs/line-cost-math";
import { orderFinancials, lineFinancials } from "@/lib/pricing/line-financials";
import Link from "next/link";
import { toast } from "sonner";
import { AnchoredDropdown } from "@/app/components/anchored-dropdown";
import Sidebar from "../../components/sidebar";
import { DatePicker } from "../../components/date-picker";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { unitForProduct } from "@/lib/po-parse/units";
import { QuickCreateCustomerDialog, QuickCreateProductDialog, splitAddress, type QuickCustomerDraft } from "./quick-create-dialogs";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { ORDER_SOURCE_LABELS } from "@/lib/order-display";
import { productRowStyle } from "@/lib/ui/product-tint";

import { Search, ArrowLeft, Upload, Plus, Trash2, Loader2, CheckCircle2, AlertCircle, X } from "lucide-react";

// Radix Select cannot hold an empty-string value; "no selection" uses this sentinel.
const NONE = "__none__";
// Spreadsheet-style cell input: shadcn Input stripped to fill its table cell edge-to-edge.
const CELL_INPUT =
  "h-8 rounded-none border-0 bg-transparent px-2 text-xs shadow-none focus-visible:bg-white focus-visible:ring-0 md:text-xs";
const FIELD_INPUT = "h-8 px-2.5 text-xs md:text-xs";
const FIELD_SELECT = "w-full px-2.5 text-xs";
const FIELD_LABEL = "mb-0.5 block text-[11px] font-semibold leading-4 text-[#3D4A42]";
const FIELD_ERROR = "mt-0.5 text-[11px] text-red-600";
const DATE_FIELD = "[&>button:first-of-type]:h-8 [&>button:first-of-type]:px-2.5";

function Required() {
  return <span aria-hidden className="text-red-700">*</span>;
}

type CustomerSummary = {
  id: string;
  name: string;
  sapCustomerCode: string | null;
  primaryLocation: { label: string; city: string } | null;
};

type CustomerLocation = {
  id: string;
  label: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  province: string | null;
  isDefault: boolean;
  isActive: boolean;
};

type ProductSuggestion = {
  id: string;
  itemName: string;
  sapItemCode: string | null;
  // Real-world fix ("when i insert Quantity, Unit should automatically
  // fill/populate with its measure (KG / EA / BOX)"): carried through
  // from /api/products (lib/product-queries.ts) so selectProduct below
  // can prefill requestedUnitCode -- still fully editable.
  unitOfMeasure: string | null;
  /** Milestone 18: catalogue category -- fresh produce gets the packing rules (PKT / NET / POC / PNT / KG). */
  category?: string | null;
  /** Milestone 76: how a suggested product differs from the order's words. */
  why?: string;
};

type ParsePoCandidate = { id: string; name: string; sapCustomerCode: string | null; storeCode: string | null; score: number };
type ParsePoProduct = { id: string; sapItemCode: string; itemName: string; unitOfMeasure: string | null; packSize: string | null; score: number };
type ParsePoResponse = {
  success: boolean;
  code?: string;
  message?: string;
  source?: "text" | "pdf-text" | "spreadsheet" | "vision";
  notes?: string[];
  header?: {
    poNumber: string | null;
    orderDate: string | null;
    requestedDeliveryDate: string | null;
    deliveryAddress: string | null;
    deliveryPhone?: string | null;
    customerAliasKey?: string | null;
    currency: string | null;
    customerNameCandidates: string[];
  };
  customer?:
    | { status: "matched"; customer: ParsePoCandidate; matchedOn: string; note: string | null; alternatives: ParsePoCandidate[] }
    | { status: "ambiguous"; searchedFor: string[]; candidates: ParsePoCandidate[] }
    | { status: "not_found"; searchedFor: string[] }
    | null;
  lines?: Array<{
    lineNumber: number;
    rawText: string;
    description: string;
    quantity: string | null;
    unit: string | null;
    unitPrice: string | null;
    warnings: string[];
    matched: ParsePoProduct | null;
    matchNote?: string | null;
    suggestions: ParsePoProduct[];
  }>;
};

type PoAnalysisState = {
  sourceLabel: string;
  lineCount: number;
  matchedCount: number;
  attentionCount: number;
  customer: ParsePoResponse["customer"];
  headerNames: string[];
  notes: string[];
};

// Milestone 12 (Sales Performance Intelligence).
type SalespersonOption = { id: string; name: string; role: string; status: string };

type CostOnFile = { unitCost: string; unitOfMeasure: string; productName?: string; matchedBy?: string };

type LineDraft = {
  key: string;
  originalProductDescription: string;
  productQuery: string;
  productId: string | null;
  sapItemCodeSnapshot: string | null;
  requestedQuantity: string;
  requestedUnitCode: string;
  customerUnitPrice: string;
  // Buying cost per unit. `unitCost` is what a person typed (empty = use the
  // buying cost on file, if any); `costOnFile` is what Buying costs says for
  // the chosen product; `totalCostTyped` is a total typed instead of a unit
  // cost. Only used by people allowed to see costs.
  unitCost: string;
  totalCostTyped: string;
  costOnFile: CostOnFile | null;
  // True once a person has typed in the cost (or total cost) box: from then on the box shows exactly what they typed,
  // even while it is empty, instead of falling back to the cost on file. "Use Buying costs" turns it off again.
  costOverridden: boolean;
  // A typed cost is also saved as the product's new Buying cost (prices permission, same unit as the product).
  saveCostToBook: boolean;
  // Why there is no cost to show (no product matched, or the product has no cost), set by the batch lookup.
  costNote: string | null;
  suggestions: ProductSuggestion[];
  showSuggestions: boolean;
  error: string | null;
  // Real-world fix ("customer price should automatically fil[l] with
  // customer price (Unit price)"): when the selected customer has a
  // price list carrying an entry for this line's product,
  // customerUnitPrice above is prefilled from it (still fully editable --
  // never silently/invisibly applied) and this note is shown next to the
  // field so the operator knows WHY it's already filled in and can judge
  // whether to change it. Mirrors app/quotations/new/new-quotation-form.
  // tsx's own priceListHint field.
  priceListHint: string | null;
  // True while the Unit Price was filled by the system: choosing another product or customer then replaces it.
  // Typing in the box clears it, and a typed (or PO) price is never replaced.
  priceAutoFilled: boolean;
  // Auto-read from a pasted message / attached PO: what the reader wants the
  // operator to double-check on this line (never blocks submission).
  parseNote: string | null;
  // The PO's own wording for this line when it was read automatically;
  // used after submit to remember "this wording = this product".
  parsedFrom: string | null;
  // Milestone 76: the products closest to the order's words while none is certain, and why the chosen one was chosen.
  closest: ProductSuggestion[];
  matchNote: string | null;
  // True while the Unit was filled by the system (from the product); a
  // different product then replaces it. Typing in the Unit box clears it.
  unitAutoFilled: boolean;
};

// `key` is an explicit parameter (rather than always generating one
// internally) so the one line created as useState's initial value can use
// a fixed, deterministic string instead of crypto.randomUUID(). Next 16's
// Cache Components prerendering treats crypto.randomUUID() -- like
// Math.random() or new Date() -- as "unstable" synchronous IO and fails
// the build if it runs during the initial render (confirmed: this is
// exactly what broke the real build with "Next.js encountered the
// unstable value `crypto.randomUUID()` in a Client Component" on
// /orders/new). Calling it inside addLine() below is fine -- that only
// ever runs from a client click handler, never during prerender. These
// keys are only ever used as a local React list key within one open form,
// never sent anywhere, so a fixed string for the one initial row is safe.
function newLine(key?: string): LineDraft {
  return {
    key: key ?? crypto.randomUUID(),
    originalProductDescription: "",
    productQuery: "",
    productId: null,
    sapItemCodeSnapshot: null,
    requestedQuantity: "",
    requestedUnitCode: "",
    customerUnitPrice: "",
    unitCost: "",
    totalCostTyped: "",
    costOnFile: null,
    costOverridden: false,
    saveCostToBook: false,
    costNote: null,
    suggestions: [],
    showSuggestions: false,
    error: null,
    priceListHint: null,
    priceAutoFilled: false,
    parseNote: null,
    parsedFrom: null,
    closest: [],
    matchNote: null,
    unitAutoFilled: false,
  };
}

// Live "Total" preview shown next to each line while filling the form
// (quantity x unit price) -- purely a client-side display convenience,
// NEVER sent to the server and with no bearing on OrderLine.lineTotal,
// which remains the APPROVED amount set later by the price-decision
// workflow (see createOrderCore's own comment in lib/orders.ts).
// Milestone 31: computed by lib/pricing/line-financials.ts, which rounds
// half-up to 4 decimals exactly as lib/order-pricing.ts does for the order
// pages (the old local copy truncated, so a fractional quantity could
// preview 0.0001 below what the order then showed).
function computeLinePreviewTotal(quantityRaw: string, unitPriceRaw: string): string | null {
  const total = lineFinancials(quantityRaw, unitPriceRaw, null).sellingTotal;
  return total === null ? null : total.replace(/\.?0+$/, "");
}

/** Money for the contribution summary: 2 decimals, up to 4 when needed. */
function moneyText(value: string): string {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 }) : value;
}

// A line counts as "started" only once the staff member has typed or
// picked something into it. The form always shows one blank row by
// default so manual entry is one click away, but that blank row must not
// force a line onto an order that was actually submitted via a pasted
// message and/or an uploaded file (modes (b)/(c) -- see the paste/upload
// section below) with no manual lines at all. Only started lines are
// validated for completeness and sent to the server.
function isLineBlank(line: LineDraft): boolean {
  return (
    line.originalProductDescription.trim() === "" &&
    line.productQuery.trim() === "" &&
    line.productId === null &&
    line.requestedQuantity.trim() === "" &&
    line.requestedUnitCode.trim() === "" &&
    line.customerUnitPrice.trim() === "" &&
    line.unitCost.trim() === ""
  );
}

function getStartedLines(lines: LineDraft[]): LineDraft[] {
  return lines.filter((line) => !isLineBlank(line));
}

/** The unit cost shown for a line: what was typed, else the buying cost on file when it is in the line's own unit, else empty. */
function effectiveUnitCost(line: LineDraft): { value: string; auto: boolean } {
  if (line.costOverridden || line.unitCost.trim() !== "") return { value: line.unitCost, auto: false };
  if (line.costOnFile && costUnitMatches(line.costOnFile.unitOfMeasure, line.requestedUnitCode)) return { value: line.costOnFile.unitCost, auto: true };
  return { value: "", auto: false };
}

/**
 * Whether a typed cost can also be saved as the product's Buying cost: "OFFER" (show the tick box), "HIDE" (nothing to
 * offer), or a short reason. Buying costs are kept per the product's own unit, so a cost typed for another kind of
 * unit (a per-KG line on a box product) stays on the order only. The server checks this again before saving.
 */
function costBookOffer(line: LineDraft): "OFFER" | "HIDE" | string {
  const typed = line.unitCost.trim();
  if (!line.costOverridden || !line.productId || !/^\d{1,14}(\.\d{1,4})?$/.test(typed) || Number(typed) <= 0) return "HIDE";
  const unit = line.requestedUnitCode.trim();
  if (line.costOnFile && !costUnitMatches(line.costOnFile.unitOfMeasure, unit)) return `Used on this order only (Buying cost is per ${line.costOnFile.unitOfMeasure}).`;
  if (line.costOnFile && Number(line.costOnFile.unitCost) === Number(typed)) return "HIDE";
  return "OFFER";
}

function blankToUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

type CreateOrderResponse = {
  success: boolean;
  message?: string;
  fieldErrors?: Record<string, string>;
  order?: { id: string; reference: string };
  idempotentReplay?: boolean;
  costBookUpdates?: { lineNumber: number; saved: boolean; message: string }[];
};

type DocumentUploadState = {
  file: File;
  status: "idle" | "uploading" | "success" | "error";
  message: string | null;
};

// Bolds the parts of a product name that match the typed words (stem-tolerant,
// same rule as the server search) so the right item is easy to spot.
function HighlightMatch({ text, query }: { text: string; query: string }) {
  const stems = query
    .toLowerCase()
    .split(/[\s,;]+/)
    .filter((t) => t.length >= 2)
    .map((t) => (t.length > 4 && t.endsWith("ies") ? t.slice(0, -3) : t.length > 4 && t.endsWith("y") ? t.slice(0, -1) : t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t))
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (stems.length === 0) return <>{text}</>;
  const parts = text.split(new RegExp(`(${stems.join("|")})`, "ig"));
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-sm bg-[#DCEBDF] px-0.5 font-semibold text-[#17251E]">
            {part}
          </mark>
        ) : (
          part
        )
      )}
    </>
  );
}

// Groups customer search results by trading chain ("1043-OK Supermarkets
// Bindura" -> "OK", "TM Supermarkets (Pvt) Ltd - Bindura" -> "TM") so a town
// search like "bindura" lists each chain's branch together. Display only.
function customerChain(name: string): string {
  const cleaned = name.replace(/^\s*\d+\s*-\s*/, "").trim();
  return (cleaned.split(/[\s\-]+/)[0] || cleaned).toUpperCase();
}

function groupCustomersByChain<T extends { name: string }>(customers: T[]) {
  const groups = new Map<string, T[]>();
  for (const customer of customers) {
    const key = customerChain(customer.name);
    groups.set(key, [...(groups.get(key) ?? []), customer]);
  }
  const showHeader = groups.size > 1;
  return [...groups.entries()].map(([chain, list]) => ({ chain, customers: list, showHeader }));
}

export default function NewOrderPage() {
  // Same prerender constraint as newLine() above: crypto.randomUUID() must
  // not run as part of the initial render. Initialize to an empty string
  // (a stable, prerenderable value) and fill it in a mount effect instead
  // -- effects only ever run client-side, after the real request, never
  // during the build's prerender pass.
  const idempotencyKey = useRef("");
  useEffect(() => {
    if (!idempotencyKey.current) {
      idempotencyKey.current = crypto.randomUUID();
    }
  }, []);

  // Pasted message/PO text and attached file(s) are independent, optional,
  // and combinable with each other and with manual order lines below --
  // per the brief, an order can be created from any one of these, or any
  // combination. Neither auto-extracts into order lines (that's
  // Milestone 2); an order submitted with no manual lines waits for a
  // human to add them after reading what's pasted/attached (see the
  // empty-state copy below and on the order detail page).
  const [pastedText, setPastedText] = useState("");
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  // Automatic reading of the pasted message / attached PO (POST /api/orders/parse-po).
  const [analysing, setAnalysing] = useState(false);
  const [analysis, setAnalysis] = useState<PoAnalysisState | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [lastAnalysedText, setLastAnalysedText] = useState("");
  // Learning: the PO's customer key ("<name> <Deliver To address>"), and the
  // pre-filled draft for "create this customer" when it isn't on file.
  const [analysisAliasKey, setAnalysisAliasKey] = useState<string | null>(null);
  const [customerDraft, setCustomerDraft] = useState<QuickCustomerDraft | null>(null);
  const [createCustomerOpen, setCreateCustomerOpen] = useState(false);
  const [productDialogLineKey, setProductDialogLineKey] = useState<string | null>(null);
  const [canManageCatalogue, setCanManageCatalogue] = useState(false);
  // Buying costs are visible only to people with the prices permission (the server decides).
  const [canSeeCosts, setCanSeeCosts] = useState(false);
  // Currency of the price list that prefilled line prices. Sent with the order so
  // the order is priced and denominated in the same currency as its snapshot prices.
  const [priceListCurrency, setPriceListCurrency] = useState<string | null>(null);
  // Real-world fix (compact order-creation UI): open by default so the
  // card's existence isn't hidden on first visit, but collapsible once
  // the salesperson has decided neither field applies to this order.

  const [source, setSource] = useState<"EMAIL" | "WHATSAPP" | "MANUAL">("EMAIL");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<CustomerSummary[]>([]);
  const [customerSearchLoading, setCustomerSearchLoading] = useState(false);
  const [showCustomerResults, setShowCustomerResults] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerSummary | null>(null);

  const [locations, setLocations] = useState<CustomerLocation[]>([]);
  const [locationsLoading, setLocationsLoading] = useState(false);
  const [customerLocationId, setCustomerLocationId] = useState<string>("");
  // Milestone 33: the delivery address is required. It is filled from the selected location (and refilled when the
  // location changes) until the person types their own; what they type is never overwritten.
  const autoAddressRef = useRef<string | null>(null);

  const [customerPoReference, setCustomerPoReference] = useState("");
  const [orderDate, setOrderDate] = useState("");
  const [requestedDeliveryDate, setRequestedDeliveryDate] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [internalNotes, setInternalNotes] = useState("");

  // Milestone 12 (Sales Performance Intelligence). Starts blank -- NEVER
  // pre-filled to the current user -- with an explicit "Unassigned"
  // option. See lib/orders.ts's createOrderCore (the `?? createdById`
  // default this picker replaces) and CustomerOrder.salespersonId's own
  // schema comment.
  const [salespersonId, setSalespersonId] = useState("");
  const [salespeople, setSalespeople] = useState<SalespersonOption[]>([]);

  useEffect(() => {
    fetch("/api/users", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (data.success) {
          const options: SalespersonOption[] = (data.users ?? []).filter(
            (u: SalespersonOption) => u.status === "ACTIVE" && (u.role === "SALESPERSON" || u.role === "SALES_MANAGER")
          );
          setSalespeople(options);
        }
      })
      .catch(() => {});
  }, []);

  const [lines, setLines] = useState<LineDraft[]>([newLine("initial-line")]);

  /** Milestone 33: fill the delivery address from a location, unless the person (or the PO) already gave one. */
  function fillAddressFromLocation(location: CustomerLocation | null) {
    const text = location ? [location.addressLine1, location.addressLine2, location.city, location.province].filter((v): v is string => Boolean(v && v.trim())).join(", ") : "";
    setDeliveryAddress((prev) => {
      if (prev.trim() !== "" && prev !== autoAddressRef.current) return prev;
      autoAddressRef.current = text || null;
      return text;
    });
  }

  // Milestone 33: lines whose unit cost is above the unit price. Warned per line, in a banner, and by a toast when one
  // appears; saving is not blocked (a loss-making line can be a deliberate decision), but it cannot go unnoticed.
  // "Update Buying cost to X": saves the typed cost as the product's Buying cost now (audited, product's own unit
  // only), then the line shows it as "From Buying costs" like any other cost on file.
  const [savingCostKey, setSavingCostKey] = useState<string | null>(null);
  async function updateBuyingCostNow(line: LineDraft, lineNumber: number) {
    if (!line.productId) return;
    const cost = line.unitCost.trim();
    const unit = line.requestedUnitCode.trim().toUpperCase();
    setSavingCostKey(line.key);
    try {
      const res = await fetch("/api/orders/buying-cost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ productId: line.productId, unitCost: cost, unit, lineNumber }),
      });
      const data = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
      if (!res.ok || !data.success) {
        toast.error("Buying cost not updated", { description: data.message ?? "Try again." });
        return;
      }
      setLines((prev) =>
        prev.map((l) =>
          l.productId === line.productId && costUnitMatches(unit, l.requestedUnitCode)
            ? {
                ...l,
                costOnFile: { unitCost: cost, unitOfMeasure: unit },
                costNote: null,
                // the line whose cost was saved now simply uses the Buying cost
                ...(l.key === line.key ? { unitCost: "", totalCostTyped: "", costOverridden: false, saveCostToBook: false } : {}),
              }
            : l
        )
      );
      toast.success("Buying cost updated", { description: data.message });
    } catch {
      toast.error("Buying cost not updated", { description: "Check your connection and try again." });
    } finally {
      setSavingCostKey(null);
    }
  }

  const lossLines = canSeeCosts ? getStartedLines(lines).filter((line) => costAbovePrice(line.customerUnitPrice, effectiveUnitCost(line).value)) : [];
  const lossCount = lossLines.length;
  const lastLossCount = useRef(0);
  useEffect(() => {
    if (lossCount > lastLossCount.current) {
      toast.warning("Buying cost is above the selling price", { description: `${lossCount} line${lossCount === 1 ? "" : "s"} would be sold below cost, so the contribution on ${lossCount === 1 ? "it" : "them"} is negative. Check the unit price and unit cost.` });
    }
    lastLossCount.current = lossCount;
  }, [lossCount]);

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // Real-world bug fix ("New Order and Repeat Order are navigating to
  // created order id instead [of a blank form]"): once an order was
  // submitted, this state correctly shows the "Order Received" screen
  // below -- but Next's client Router Cache (this app runs with
  // cacheComponents: true, see next.config.ts) can reuse THIS component
  // instance, createdOrder and all, on a soft client-side <Link>
  // navigation back to /orders/new, instead of giving the page a fresh
  // mount. A staff member who had just submitted order A, then later
  // clicked "New Order" (sidebar / Orders page / dashboard) or "Repeat
  // this order" on a completely different order B, would land straight
  // back on order A's stale confirmation screen -- never seeing a blank
  // form, and never getting order B's lines pre-filled.
  //
  // The fix is NOT in this file: it's at every entry point that
  // navigates here (app/components/sidebar.tsx's "New Order" item,
  // app/orders/page.tsx's "New order" button, app/page.tsx's
  // "Create New Order" button, and app/orders/[id]/page.tsx's "Repeat
  // this order" button), each changed from next/link's <Link> to a
  // plain <a>. A full browser navigation always discards all client
  // state and gives this component a genuinely fresh mount, which is
  // what makes createdOrder (and the one-shot repeatFrom-prefill effect
  // below, guarded by repeatFromAppliedRef) safe to model as "only ever
  // set once per page visit" the way they're written here -- that
  // assumption only holds with a real fresh mount on every visit.
  const [createdOrder, setCreatedOrder] = useState<{ id: string; reference: string } | null>(null);
  const [documentUploads, setDocumentUploads] = useState<DocumentUploadState[]>([]);

  // Milestone 2C: one-click re-order. repeatBannerText/repeatLoadError are
  // purely informational (the staff member still reviews and submits
  // manually -- nothing is created by loading this page). pendingRepeatLocationIdRef
  // is consumed by the locations-loading effect below, not read directly here.
  const [repeatBannerText, setRepeatBannerText] = useState<string | null>(null);
  const [repeatLoadError, setRepeatLoadError] = useState<string | null>(null);
  const repeatFromAppliedRef = useRef(false);
  // M56: "Create the order from this email" (Message inbox) -- the email whose PO this order is made from.
  const fromMessageAppliedRef = useRef(false);
  const fromMessageIdRef = useRef<string | null>(null);
  const pendingRepeatLocationIdRef = useRef<string | null>(null);

  // Debounced customer search. Nothing is reset synchronously when the
  // query is empty -- the results dropdown's own JSX guard
  // (`customerQuery.trim() !== ""`) already hides stale results, so no
  // effect-body setState is needed for that case (an effect whose only job
  // is mirroring a value into state, with no real subscription, is exactly
  // what react-hooks/set-state-in-effect flags -- see CHANGES.md).
  // Display-only: whether to offer "Add product" (POST /api/products
  // enforces the role server-side regardless).
  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/session", { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        const role = data?.user?.role;
        if (!cancelled && (role === "SALES_MANAGER" || role === "ADMINISTRATOR")) setCanManageCatalogue(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/orders/line-cost", { cache: "no-store" })
      .then((r) => r.json())
      .then((data) => {
        if (!cancelled && data?.canSeeCosts === true) setCanSeeCosts(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Selling prices for every line with a product: the customer's own price, else their price list. Asked in one request
  // for all lines, before a customer is chosen too (shared list), and again when the product or the customer changes.
  const priceAsked = useRef<Map<string, string>>(new Map());
  const priceCustomerId = selectedCustomer?.id ?? null;
  useEffect(() => {
    const pending = lines.flatMap((line) => {
      if (!line.productId || (line.customerUnitPrice.trim() !== "" && !line.priceAutoFilled)) return [];
      const sig = `${priceCustomerId ?? ""}|${line.productId}`;
      return priceAsked.current.get(line.key) === sig ? [] : [{ key: line.key, productId: line.productId, sig }];
    });
    for (let i = 0; i < pending.length; i += 200) {
      const chunk = pending.slice(i, i + 200);
      for (const l of chunk) priceAsked.current.set(l.key, l.sig);
      const byKey = new Map(chunk.map((l) => [l.key, l]));
      // An answer counts only while the line still has that product and customer, and nobody typed a price meanwhile.
      const fill = (change: (line: LineDraft) => Partial<LineDraft>) =>
        setLines((prev) => prev.map((line) => {
          const l = byKey.get(line.key);
          if (!l || line.productId !== l.productId || priceAsked.current.get(line.key) !== l.sig) return line;
          if (line.customerUnitPrice.trim() !== "" && !line.priceAutoFilled) return line;
          return { ...line, ...change(line) };
        }));
      fetch("/api/price-lists/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ customerId: priceCustomerId, productIds: [...new Set(chunk.map((l) => l.productId))] }),
      })
        .then((res) => res.json())
        .then((data: { success?: boolean; currencyCode?: string | null; priceListCode?: string | null; prices?: Record<string, { unitPrice: string; source: "CUSTOMER_OVERRIDE" | "PRICE_LIST" }> }) => {
          if (!data.success || !data.prices) throw new Error("lookup failed");
          const { prices, currencyCode, priceListCode } = data;
          if (currencyCode && Object.keys(prices).length > 0) setPriceListCurrency(currencyCode);
          fill((line) => {
            const found = prices[line.productId!];
            if (!found) return { customerUnitPrice: "", priceAutoFilled: false, priceListHint: priceCustomerId ? "No price on file. Add it on the Prices page, or enter it here." : "No price on the shared list. Choose the customer, or enter it." };
            return {
              customerUnitPrice: found.unitPrice,
              priceAutoFilled: true,
              priceListHint: found.source === "CUSTOMER_OVERRIDE" ? `Customer's own price (${currencyCode})` : `From ${priceListCode} (${currencyCode})`,
            };
          });
        })
        .catch(() => fill(() => ({ customerUnitPrice: "", priceAutoFilled: false, priceListHint: "The price could not be loaded. Pick the product again, or enter it." })));
    }
  }, [lines, priceCustomerId]);

  // Buying costs for every line, in one request per batch. A line is looked up by its chosen product, else by its SAP
  // code (typed in the catalogue box), else by its description as written on the PO, and looked up again whenever
  // any of those change. A cost someone typed is never replaced.
  const costAsked = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (!canSeeCosts) return;
    const pending = lines
      .map((line) => {
        const code = line.sapItemCodeSnapshot ?? (/^\d{2,10}$/.test(line.productQuery.trim()) ? line.productQuery.trim() : null);
        const description = line.originalProductDescription.trim() || (line.productId ? "" : line.productQuery.trim());
        const sig = line.costOverridden || line.unitCost.trim() !== "" || (!line.productId && !code && description.length < 3) ? "" : `${line.productId ?? ""}|${code ?? ""}|${description.toLowerCase()}`;
        return { key: line.key, productId: line.productId, code, description, sig };
      })
      .filter((l) => l.sig !== "" && costAsked.current.get(l.key) !== l.sig);
    if (pending.length === 0) return;
    const timer = setTimeout(async () => {
      for (let i = 0; i < pending.length; i += 200) {
        const chunk = pending.slice(i, i + 200);
        for (const l of chunk) costAsked.current.set(l.key, l.sig);
        try {
          const res = await fetch("/api/orders/line-cost", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            cache: "no-store",
            body: JSON.stringify({
              currency: priceListCurrency ?? "USD",
              customerId: selectedCustomer?.id,
              lines: chunk.map((l) => ({ key: l.key, productId: l.productId ?? undefined, code: l.code ?? undefined, description: l.description || undefined })),
            }),
          });
          const data = (await res.json()) as { success?: boolean; results?: { key: string; productId: string | null; productName: string | null; matchedBy: string | null; cost: { unitCost: string; unitOfMeasure: string } | null }[] };
          if (!data.success || !data.results) throw new Error("lookup failed");
          const byKey = new Map(data.results.map((r) => [r.key, r]));
          const sigByKey = new Map(chunk.map((l) => [l.key, l.sig]));
          setLines((prev) =>
            prev.map((line) => {
              const r = byKey.get(line.key);
              const code = line.sapItemCodeSnapshot ?? (/^\d{2,10}$/.test(line.productQuery.trim()) ? line.productQuery.trim() : null);
              const description = line.originalProductDescription.trim() || (line.productId ? "" : line.productQuery.trim());
              const nowSig = `${line.productId ?? ""}|${code ?? ""}|${description.toLowerCase()}`;
              if (!r || sigByKey.get(line.key) !== nowSig) return line; // the line changed while we were asking
              if (r.cost) {
                const fillUnit = line.requestedUnitCode.trim() === "";
                return {
                  ...line,
                  costOnFile: { unitCost: r.cost.unitCost, unitOfMeasure: r.cost.unitOfMeasure, productName: r.productName ?? undefined, matchedBy: r.matchedBy ?? undefined },
                  costNote: null,
                  ...(fillUnit ? { requestedUnitCode: r.cost.unitOfMeasure, unitAutoFilled: true } : {}),
                };
              }
              return {
                ...line,
                costOnFile: null,
                costNote: r.productId ? `${r.productName ?? "This product"} has no buying cost yet. Enter one.` : "No product matched this description. Pick the catalogue product, or enter the cost.",
              };
            })
          );
        } catch {
          // The cost box stays editable; a person can type the cost. Ask again on the next change.
          for (const l of chunk) costAsked.current.delete(l.key);
        }
      }
    }, 450);
    return () => clearTimeout(timer);
  }, [lines, canSeeCosts, priceListCurrency, selectedCustomer?.id]);

  useEffect(() => {
    const query = customerQuery.trim();
    if (query === "") return;

    const timer = setTimeout(() => {
      setCustomerSearchLoading(true);
      fetch(`/api/customers?search=${encodeURIComponent(query)}&pageSize=30&status=ACTIVE`, { cache: "no-store" })
        .then((res) => res.json())
        .then((data) => {
          if (data.success) setCustomerResults(data.customers ?? []);
        })
        .catch(() => setCustomerResults([]))
        .finally(() => setCustomerSearchLoading(false));
    }, 300);

    return () => clearTimeout(timer);
  }, [customerQuery]);

  // Load the selected customer's delivery locations. Same rationale as
  // above for the early-exit branch -- locations/customerLocationId are
  // only ever read in JSX while selectedCustomer is set, so clearing them
  // synchronously when it becomes null isn't needed.
  useEffect(() => {
    if (!selectedCustomer) return;

    let ignore = false;
    Promise.resolve()
      .then(() => {
        setLocationsLoading(true);
        return fetch(`/api/customers/${selectedCustomer.id}`, { cache: "no-store" });
      })
      .then((res) => res.json())
      .then((data) => {
        if (ignore) return;
        if (data.success) {
          const activeLocations: CustomerLocation[] = (data.customer?.locations ?? []).filter(
            (loc: CustomerLocation) => loc.isActive
          );
          setLocations(activeLocations);
          // Milestone 2C: one-click re-order. Prefer the ORIGINAL order's
          // own location (if it's still an active location for this
          // customer) over this effect's own default-location fallback.
          // Consumed (and cleared) here exactly once per customer
          // selection, so picking a different customer afterwards falls
          // back to today's plain default-location behavior unchanged.
          const pendingLocationId = pendingRepeatLocationIdRef.current;
          pendingRepeatLocationIdRef.current = null;
          const pendingLocation = pendingLocationId ? activeLocations.find((loc) => loc.id === pendingLocationId) : undefined;
          const defaultLocation = activeLocations.find((loc) => loc.isDefault);
          const chosen = pendingLocation ?? defaultLocation ?? null;
          setCustomerLocationId(chosen?.id ?? "");
          fillAddressFromLocation(chosen);
        }
      })
      .catch(() => {
        if (!ignore) setLocations([]);
      })
      .finally(() => {
        if (!ignore) setLocationsLoading(false);
      });

    return () => {
      ignore = true;
    };
  }, [selectedCustomer]);

  // Milestone 2C: one-click re-order. Reads `?repeatFrom=<orderId>` via
  // window.location.search directly (NOT Next's useSearchParams() hook)
  // to sidestep that hook's Suspense-boundary requirement entirely on
  // this already-"use client" page -- same prerender-safety reasoning as
  // the crypto.randomUUID() comments elsewhere in this file: this effect
  // only ever runs client-side, after the real request.
  useEffect(() => {
    if (repeatFromAppliedRef.current) return;
    repeatFromAppliedRef.current = true;

    const searchParams = new URLSearchParams(window.location.search);
    const repeatFrom = searchParams.get("repeatFrom");
    if (!repeatFrom) return;
    // followUp=1: extra items for an order whose picking already started --
    // same customer/location/PO, but no copied lines (only the new items).
    const followUp = searchParams.get("followUp") === "1";

    let ignore = false;
    (async () => {
      try {
        const orderResponse = await fetch(`/api/orders/${repeatFrom}`, { cache: "no-store" });
        const orderBody = await orderResponse.json();
        if (ignore) return;
        if (!orderResponse.ok || !orderBody.success) {
          setRepeatLoadError(orderBody.message ?? "Could not load that order to repeat it.");
          return;
        }

        const original = orderBody.order as {
          reference: string;
          customerPoReference?: string | null;
          deliveryAddress: string | null;
          customer: { id: string } | null;
          customerLocation: { id: string } | null;
          lines: {
            originalProductDescription: string;
            productId: string | null;
            sapItemCodeSnapshot: string | null;
            requestedQuantity: string;
            requestedUnitCode: string;
            customerUnitPrice: string | null;
          }[];
        };

        if (!original.customer) {
          setRepeatLoadError("That order has no customer on file and can't be repeated.");
          return;
        }

        const customerResponse = await fetch(`/api/customers/${original.customer.id}`, { cache: "no-store" });
        const customerBody = await customerResponse.json();
        if (ignore) return;
        if (!customerResponse.ok || !customerBody.success) {
          setRepeatLoadError("Could not load the customer for that order.");
          return;
        }
        const customerData = customerBody.customer as { id: string; name: string; sapCustomerCode: string | null };

        setSource("MANUAL");
        setSelectedCustomer({
          id: customerData.id,
          name: customerData.name,
          sapCustomerCode: customerData.sapCustomerCode,
          primaryLocation: null,
        });
        // Consumed by the locations-loading effect above, once that
        // effect's own fetch (triggered by setSelectedCustomer above)
        // resolves -- never read directly in this effect.
        pendingRepeatLocationIdRef.current = original.customerLocation?.id ?? null;
        setDeliveryAddress(original.deliveryAddress ?? "");

        if (followUp) {
          // M85: one order per PO number, so the extra items are an addition to it; the invoice's number still finds it.
          if (original.customerPoReference) setCustomerPoReference(additionPo(original.customerPoReference));
          setInternalNotes(`Additional items for order ${original.reference} (added after it was compared with its invoice).`);
          setRepeatBannerText(`Follow-up to order ${original.reference} -- add only the extra items the customer asked for, then submit.`);
          return;
        }

        if (original.lines.length > 0) {
          setLines(
            original.lines.map((line) => ({
              ...newLine(),
              originalProductDescription: line.originalProductDescription,
              // No single-product-lookup endpoint exists to re-derive the
              // product's display name from just a productId -- the SAP
              // item code snapshot is the pragmatic placeholder shown in
              // the search box; the human reviews/re-searches as needed.
              productQuery: line.sapItemCodeSnapshot ?? "",
              productId: line.productId,
              sapItemCodeSnapshot: line.sapItemCodeSnapshot,
              requestedQuantity: line.requestedQuantity,
              requestedUnitCode: line.requestedUnitCode,
              customerUnitPrice: line.customerUnitPrice ?? "",
            }))
          );
        }

        // customerPoReference/internalNotes/orderDate/requestedDeliveryDate
        // are deliberately left blank -- per the approved scope, a repeat
        // order is a fresh order the human re-enters those for, not a
        // literal clone of the original's paperwork.
        setRepeatBannerText(`Pre-filled from order ${original.reference} -- review the lines and dates, then submit.`);
      } catch {
        if (!ignore) setRepeatLoadError("Could not reach the server to load that order.");
      }
    })();

    return () => {
      ignore = true;
    };
  }, []);

  function updateLine(key: string, patch: Partial<LineDraft>) {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  function addLine() {
    setLines((prev) => [...prev, newLine()]);
  }

  function removeLine(key: string) {
    setLines((prev) => (prev.length > 1 ? prev.filter((line) => line.key !== key) : prev));
  }

  // Debounced per-line catalogue search -- matches by SAP code, item name
  // or barcode (the same /api/products search the Products page itself
  // uses; see lib/product-queries.ts's listProducts for the OR'd match).
  const productSearchTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  // Latest request per line: a slow response for an older search must never
  // replace the results of what the user is typing now.
  const productSearchSeq = useRef<Record<string, number>>({});
  const [productSearchMeta, setProductSearchMeta] = useState<Record<string, { query: string; total: number; loading: boolean }>>({});
  // The name of the product chosen on each line. Words typed over it without choosing another must never stand next to
  // the old product's code: leaving the box puts the name back, and emptying it takes the product off the line.
  const chosenNames = useRef<Record<string, string>>({});
  function leaveProductBox(line: LineDraft) {
    const name = chosenNames.current[line.key];
    const typed = line.productQuery.trim();
    if (line.productId && typed === "") return updateLine(line.key, { showSuggestions: false, productId: null, sapItemCodeSnapshot: null, matchNote: null, costOnFile: null, costNote: null, ...(line.priceAutoFilled ? { customerUnitPrice: "", priceAutoFilled: false, priceListHint: null } : {}) });
    updateLine(line.key, { showSuggestions: false, ...(line.productId && name && typed !== name.trim() ? { productQuery: name } : {}) });
  }
  // The option the arrow keys are on.
  const [activeOption, setActiveOption] = useState<{ key: string; at: number } | null>(null);
  function handleProductQueryChange(key: string, value: string, options?: { keepQuery?: boolean }) {
    // keepQuery: searching for the PO's own wording on focus, without
    // writing it into the search box.
    updateLine(key, options?.keepQuery ? { showSuggestions: true } : { productQuery: value, showSuggestions: true });

    setActiveOption(null);
    if (productSearchTimers.current[key]) clearTimeout(productSearchTimers.current[key]);
    const seq = (productSearchSeq.current[key] ?? 0) + 1;
    productSearchSeq.current[key] = seq;
    if (value.trim() === "") {
      updateLine(key, { suggestions: [] });
      setProductSearchMeta((prev) => ({ ...prev, [key]: { query: "", total: 0, loading: false } }));
      return;
    }
    setProductSearchMeta((prev) => ({ ...prev, [key]: { query: value.trim(), total: prev[key]?.total ?? 0, loading: true } }));
    productSearchTimers.current[key] = setTimeout(() => {
      // Up to 50 best matches, ranked by relevance on the server (every word
      // must match, plural/singular tolerant); the list scrolls.
      fetch(`/api/products?view=lookup&search=${encodeURIComponent(value.trim())}&pageSize=50`, { cache: "no-store" })
        .then((res) => res.json())
        .then((data) => {
          if (productSearchSeq.current[key] !== seq) return;
          setProductSearchMeta((prev) => ({ ...prev, [key]: { query: value.trim(), total: data?.pagination?.totalItems ?? (data.products ?? []).length, loading: false } }));
          if (data.success) {
            updateLine(key, {
              suggestions: (data.products ?? []).map((p: ProductSuggestion) => ({
                id: p.id,
                itemName: p.itemName,
                sapItemCode: p.sapItemCode,
                unitOfMeasure: p.unitOfMeasure,
                category: p.category ?? null,
              })),
            });
          }
        })
        .catch(() => {
          if (productSearchSeq.current[key] === seq) setProductSearchMeta((prev) => ({ ...prev, [key]: { query: value.trim(), total: 0, loading: false } }));
        });
    }, 250);
  }

  // Unit for a product (Milestone 18, lib/po-parse/units.ts unitForProduct):
  // its SAP unit of measure if set; else the unit the name states (P/KG, PNT,
  // PKT, NET, POC, EACH, BOX); else, for fresh produce, the packing rules
  // (loose -> KG, 6's -> PNT, 500g -> PNT, 1.5kg -> PKT, 2kg -> NET, 4kg -> POC);
  // else the trailing pack size's unit.
  function productUnit(product: { itemName: string; unitOfMeasure: string | null; category?: string | null }): string | null {
    return unitForProduct(product);
  }

  function selectProduct(key: string, product: ProductSuggestion) {
    chosenNames.current[key] = product.itemName;
    priceAsked.current.delete(key); // picking a product, even the same one, asks for its price again
    setLines((prev) =>
      prev.map((line) =>
        line.key === key
          ? {
              ...line,
              productId: product.id,
              sapItemCodeSnapshot: product.sapItemCode,
              productQuery: product.itemName,
              originalProductDescription: line.originalProductDescription.trim()
                ? line.originalProductDescription
                : product.itemName,
              // Real-world fix: auto-fill Unit from the product's own SAP
              // unit-of-measure (KG / EA / BOX) -- only when the operator
              // hasn't already typed one, same non-clobber rule as the
              // price-list prefill below.
              // Most catalogue items have no SAP unit, so fall back to the
              // unit written in the item name (P/KG, 250G-PTN, EACH, BOX...).
              // Filled when empty, and replaced when it was filled by the
              // system for a previously selected product; never overwrites a
              // unit the operator (or the PO) wrote.
              ...(() => {
                const derived = productUnit(product);
                if (derived && (!line.requestedUnitCode.trim() || line.unitAutoFilled)) {
                  return { requestedUnitCode: derived, unitAutoFilled: true };
                }
                return {};
              })(),
              suggestions: [],
              showSuggestions: false,
              closest: [],
              matchNote: null,
              priceListHint: null,
              ...(line.priceAutoFilled ? { customerUnitPrice: "", priceAutoFilled: false } : {}),
              parseNote: null,
              costOnFile: null,
              costNote: null,
            }
          : line
      )
    );
  }

  // Reads a pasted message or one attached file and pre-fills the customer,
  // header fields and order lines. Fills only what is still blank/unset and
  // appends lines after any the operator already entered -- it never
  // overwrites manual work. Everything stays editable; nothing is submitted.
  async function analysePo(input: { text?: string; file?: File }) {
    setAnalysing(true);
    setAnalysisError(null);
    try {
      const form = new FormData();
      if (input.text) form.set("text", input.text);
      if (input.file) form.set("file", input.file);
      if (selectedCustomer) form.set("customerId", selectedCustomer.id);

      const response = await fetch("/api/orders/parse-po", { method: "POST", body: form });
      const data: ParsePoResponse = await response.json().catch(() => ({ success: false, message: "Unexpected response from the server." }));
      if (!response.ok || !data.success || !data.lines) {
        setAnalysis(null);
        setAnalysisError(data.message ?? "The order could not be read automatically. Enter the lines manually.");
        return;
      }

      if (!selectedCustomer && data.customer?.status === "matched") {
        const c = data.customer.customer;
        setSelectedCustomer({ id: c.id, name: c.name, sapCustomerCode: c.sapCustomerCode, primaryLocation: null });
      }

      const header = data.header;
      setAnalysisAliasKey(header?.customerAliasKey ?? null);
      if (data.customer && data.customer.status !== "matched") {
        const { addressLine1, city } = splitAddress(header?.deliveryAddress);
        setCustomerDraft({
          name: header?.customerNameCandidates[0] ?? "",
          sapCustomerCode: "",
          phone: header?.deliveryPhone ?? "",
          addressLine1,
          city,
        });
      } else {
        setCustomerDraft(null);
      }
      if (header) {
        if (header.poNumber) setCustomerPoReference((prev) => (prev.trim() ? prev : header.poNumber!));
        if (header.orderDate) setOrderDate((prev) => prev || header.orderDate!);
        if (header.requestedDeliveryDate) setRequestedDeliveryDate((prev) => prev || header.requestedDeliveryDate!);
        if (header.deliveryAddress) setDeliveryAddress((prev) => (prev.trim() ? prev : header.deliveryAddress!));
        if (header.currency && (header.currency === "USD" || header.currency === "ZWG")) setPriceListCurrency((prev) => prev ?? header.currency);
      }

      const created: LineDraft[] = data.lines.map((l) => {
        const matched = l.matched;
        const attention = !matched || l.warnings.length > 0 || !l.quantity || !l.unit;
        return {
          ...newLine(),
          originalProductDescription: l.description,
          parsedFrom: l.description,
          productQuery: matched ? matched.itemName : "",
          productId: matched ? matched.id : null,
          sapItemCodeSnapshot: matched ? matched.sapItemCode : null,
          requestedQuantity: l.quantity ?? "",
          requestedUnitCode: l.unit ?? "",
          // Unit taken from the matched product rather than written on the PO.
          unitAutoFilled: Boolean(matched && l.unit && l.unit === productUnit(matched)),
          customerUnitPrice: l.unitPrice ?? "",
          priceListHint: l.unitPrice ? "From the customer's PO" : null,
          suggestions: [],
          closest: !matched ? l.suggestions : [],
          matchNote: l.matchNote ?? null,
          showSuggestions: false,
          parseNote: attention
            ? [
                // The buttons under the product box already say this.
                ...l.warnings.filter((w) => matched || l.suggestions.length === 0 || !w.startsWith("Choose the product")),
                !l.quantity ? "Quantity not on the PO -- enter it." : null,
                !l.unit ? "Unit not on the PO -- enter it." : null,
              ]
                .filter((w, i, arr): w is string => Boolean(w) && arr.indexOf(w) === i)
                .join(" ")
            : null,
        };
      });

      setLines((prev) => {
        const kept = prev.filter((line) => !isLineBlank(line));
        return [...kept, ...created];
      });

      const matchedCount = data.lines.filter((l) => l.matched).length;
      const attentionCount = created.filter((l) => l.parseNote || !l.productId).length;
      setAnalysis({
        sourceLabel: data.source === "vision" ? "image reader" : data.source === "pdf-text" ? "PDF" : data.source === "spreadsheet" ? "spreadsheet" : "text",
        lineCount: data.lines.length,
        matchedCount,
        attentionCount,
        customer: data.customer ?? null,
        headerNames: header?.customerNameCandidates ?? [],
        notes: data.notes ?? [],
      });
      toast.success(`Read ${data.lines.length} line${data.lines.length === 1 ? "" : "s"}`, {
        description: `${matchedCount} matched to the catalogue${attentionCount > 0 ? `, ${attentionCount} need a quick check` : ""}.`,
      });
    } catch {
      setAnalysisError("Could not reach the server to read the order. Enter the lines manually.");
    } finally {
      setAnalysing(false);
    }
  }

  // M56: `?fromMessage=<messageIntakeId>[&attachment=<attachmentId>]` loads that email's attachment (or, without one,
  // its text) into the same reader as an upload here. Nothing is saved until the operator saves the order.
  useEffect(() => {
    if (fromMessageAppliedRef.current) return;
    fromMessageAppliedRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const messageId = params.get("fromMessage");
    if (!messageId || !/^[a-z0-9]{20,40}$/i.test(messageId)) return;
    const attachmentId = params.get("attachment");
    fromMessageIdRef.current = messageId;
    (async () => {
      try {
        if (attachmentId && /^[a-z0-9]{20,40}$/i.test(attachmentId)) {
          const res = await fetch(`/api/channels/intake/${messageId}/attachments/${attachmentId}`, { cache: "no-store" });
          if (!res.ok) throw new Error("attachment");
          const blob = await res.blob();
          const disposition = res.headers.get("content-disposition") ?? "";
          const named = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="([^"]+)"/i.exec(disposition)?.[1];
          const file = new File([blob], named ? decodeURIComponent(named) : "email-attachment", { type: blob.type || "application/octet-stream" });
          setSelectedFiles([file]);
          void analysePo({ file });
        } else {
          const res = await fetch(`/api/channels/intake/${messageId}`, { cache: "no-store" });
          const data = (await res.json().catch(() => null)) as { intake?: { bodyText?: string | null } } | null;
          const text = data?.intake?.bodyText?.trim() ?? "";
          if (!res.ok || !text) throw new Error("text");
          setPastedText(text);
          void analysePo({ text });
        }
      } catch {
        setAnalysisError("The email could not be loaded. Open it in the Message inbox and try again.");
      }
    })();
    // Runs once, on arrival; analysePo is a stable function of this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function chooseAnalysedCustomer(candidate: ParsePoCandidate) {
    setSelectedCustomer({ id: candidate.id, name: candidate.name, sapCustomerCode: candidate.sapCustomerCode, primaryLocation: null });
    setAnalysis((prev) => (prev ? { ...prev, customer: { status: "matched", customer: candidate, matchedOn: "", note: null, alternatives: [] } } : prev));
  }

  function applyCreatedCustomer(customer: { id: string; name: string; sapCustomerCode: string | null }) {
    setSelectedCustomer({ id: customer.id, name: customer.name, sapCustomerCode: customer.sapCustomerCode, primaryLocation: null });
    toast.success("Customer created", { description: customer.name });
  }

  function applyCreatedProduct(lineKey: string, product: { id: string; sapItemCode: string; itemName: string; unitOfMeasure: string | null }) {
    selectProduct(lineKey, product);
    toast.success("Product added to the catalogue", { description: `${product.sapItemCode} ${product.itemName}` });
  }

  // Remember what the operator confirmed: the customer for this Deliver To
  // block, and for every line -- read from a PO or typed -- the product its
  // wording means. The next order, in the same or like words, is then filled
  // by itself (lib/matching/order-matcher.ts). Best-effort:
  // a failure here never affects the order that was just created.
  function learnFromConfirmedOrder(customerId: string, submitted: LineDraft[]) {
    const products = submitted
      .map((line) => ({ rawText: (line.parsedFrom ?? line.originalProductDescription).trim(), productId: line.productId, name: line.productQuery.trim() }))
      .filter((line): line is typeof line & { productId: string } => line.productId !== null && line.rawText.length >= 2 && line.rawText.toLowerCase() !== line.name.toLowerCase())
      .map(({ rawText, productId }) => ({ rawText, productId }));
    if (!analysisAliasKey && products.length === 0) return;
    void fetch("/api/orders/parse-po/learn", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customerId, customerAliasKey: analysisAliasKey, products }),
    }).catch(() => {});
  }

  function handleFilesPicked(picked: File[]) {
    if (picked.length === 0) return;
    setSelectedFiles((prev) => [...prev, ...picked]);
    // Read the first file straight away (one PO per file); the rest are
    // kept as attachments and can be read by re-attaching them one at a time.
    void analysePo({ file: picked[0] });
  }

  function removeSelectedFile(index: number) {
    setSelectedFiles((prev) => prev.filter((_, i) => i !== index));
  }

  function validateClientSide(): { error: string | null; startedLines: LineDraft[]; lineKey?: string } {
    const startedLines = getStartedLines(lines);

    if (!selectedCustomer) {
      return { error: "Select a customer before submitting.", startedLines };
    }
    // Milestone 33: required header fields (the server checks them again).
    if (!customerPoReference.trim()) return { error: "Enter the customer's PO reference.", startedLines };
    if (!orderDate) return { error: "Pick the order date.", startedLines };
    if (!requestedDeliveryDate) return { error: "Pick the requested delivery date.", startedLines };
    if (requestedDeliveryDate < orderDate) return { error: "Requested delivery cannot be before the order date.", startedLines };
    if (!salespersonId) return { error: "Choose the salesperson this order belongs to.", startedLines };
    if (!deliveryAddress.trim()) return { error: "Enter the delivery address (or choose a delivery location).", startedLines };

    for (const line of startedLines) {
      if (!line.originalProductDescription.trim()) {
        return { error: "Every order line you've started needs a product description.", startedLines, lineKey: line.key };
      }
      if (!line.requestedQuantity.trim()) {
        return { error: "Every order line you've started needs a quantity.", startedLines, lineKey: line.key };
      }
      if (!/^\d{1,14}(\.\d{1,4})?$/.test(line.requestedQuantity.trim()) || Number(line.requestedQuantity) <= 0) {
        return {
          error: "Quantity must be a positive number with up to 4 decimal places.",
          startedLines,
          lineKey: line.key,
        };
      }
      if (!line.requestedUnitCode.trim()) {
        return { error: "Every order line you've started needs a unit (e.g. KG, EA, BOX).", startedLines, lineKey: line.key };
      }
      if (!line.customerUnitPrice.trim()) {
        return { error: "Every order line you've started needs a unit price.", startedLines, lineKey: line.key };
      }
      if (!/^\d{1,14}(\.\d{1,4})?$/.test(line.customerUnitPrice.trim())) {
        return { error: "Unit price must be a number with up to 4 decimal places.", startedLines, lineKey: line.key };
      }
      if (canSeeCosts && effectiveUnitCost(line).value.trim() === "") {
        return { error: "Every order line you've started needs a unit cost. It fills from Buying costs when one is on file; otherwise type it.", startedLines, lineKey: line.key };
      }
      if (canSeeCosts && line.unitCost.trim() !== "" && !/^\d{1,14}(\.\d{1,4})?$/.test(line.unitCost.trim())) {
        return { error: "Unit cost must be a number with up to 4 decimal places.", startedLines, lineKey: line.key };
      }
    }

    const hasPastedText = pastedText.trim() !== "";
    const hasFiles = selectedFiles.length > 0;
    if (startedLines.length === 0 && !hasPastedText && !hasFiles) {
      return {
        error: "Add at least one order line, paste the customer's message, or attach a file before submitting.",
        startedLines,
      };
    }

    return { error: null, startedLines };
  }

  async function uploadOneDocument(orderId: string, index: number, file: File) {
    setDocumentUploads((prev) =>
      prev.map((upload, i) => (i === index ? { ...upload, status: "uploading", message: null } : upload))
    );
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("documentType", "CUSTOMER_PO");
      const response = await fetch(`/api/orders/${orderId}/documents`, {
        method: "POST",
        body: formData,
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setDocumentUploads((prev) =>
          prev.map((upload, i) =>
            i === index
              ? { ...upload, status: "error", message: data.message ?? "The order was created, but this file failed to upload." }
              : upload
          )
        );
        return;
      }
      setDocumentUploads((prev) =>
        prev.map((upload, i) => (i === index ? { ...upload, status: "success", message: null } : upload))
      );
    } catch {
      setDocumentUploads((prev) =>
        prev.map((upload, i) =>
          i === index
            ? {
                ...upload,
                status: "error",
                message: "The order was created, but this file failed to upload. Check your connection and retry.",
              }
            : upload
        )
      );
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const { error: clientError, startedLines, lineKey } = validateClientSide();
    if (!clientError && lossCount > 0) toast.warning("Saving with lines below cost", { description: `${lossCount} line${lossCount === 1 ? " has a" : "s have a"} buying cost above the selling price.` });
    if (clientError) {
      setFormError(clientError);
      // The form is long (a 43-line PO is common): show the problem where the
      // user is looking (toast) AND take them to it, instead of leaving the
      // message at the top of the page.
      toast.error("Can't submit yet", { description: clientError });
      if (lineKey) {
        const lineIndex = getStartedLines(lines).findIndex((line) => line.key === lineKey);
        setLines((prev) => prev.map((line) => (line.key === lineKey ? { ...line, error: clientError } : line)));
        document.getElementById(`order-line-${lineKey}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
        if (lineIndex >= 0) setFormError(`Line ${lineIndex + 1}: ${clientError}`);
      } else if (!selectedCustomer) {
        document.getElementById("order-customer-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      return;
    }
    if (!selectedCustomer) return;

    setSubmitting(true);

    const body: Record<string, unknown> = {
      customerId: selectedCustomer.id,
      source,
      idempotencyKey: idempotencyKey.current,
      lines: startedLines.map((line) => ({
        originalProductDescription: line.originalProductDescription.trim(),
        productId: line.productId ?? undefined,
        sapItemCodeSnapshot: line.sapItemCodeSnapshot ?? undefined,
        requestedQuantity: line.requestedQuantity.trim(),
        requestedUnitCode: line.requestedUnitCode.trim().toUpperCase(),
        customerUnitPrice: blankToUndefined(line.customerUnitPrice),
        // Only a cost someone typed is sent; otherwise the server looks the cost up itself.
        // A line with no catalogue product cannot be costed by the server from an id, so the cost found from its
        // code or description (shown in the box) is sent with it.
        ...(canSeeCosts ? { unitCost: blankToUndefined(line.unitCost) ?? (line.productId ? undefined : blankToUndefined(effectiveUnitCost(line).value)) } : {}),
      })),
    };

    if (priceListCurrency && startedLines.some((line) => line.priceListHint)) body.currency = priceListCurrency;
    if (customerLocationId) body.customerLocationId = customerLocationId;
    // Milestone 12 (Sales Performance Intelligence). Omitted entirely
    // when blank -- never sent as "" -- so the server's own
    // `?? null` resolution (lib/orders.ts's createOrderCore) is what
    // actually decides "unassigned," not this client.
    if (salespersonId) body.salespersonId = salespersonId;
    const poRef = blankToUndefined(customerPoReference);
    if (poRef) body.customerPoReference = poRef;
    if (orderDate) body.orderDate = orderDate;
    if (requestedDeliveryDate) body.requestedDeliveryDate = requestedDeliveryDate;
    const deliveryAddr = blankToUndefined(deliveryAddress);
    if (deliveryAddr) body.deliveryAddress = deliveryAddr;
    const sourceText = blankToUndefined(pastedText);
    if (sourceText) body.originalSourceText = sourceText;
    const notes = blankToUndefined(internalNotes);
    if (notes) body.internalNotes = notes;

    try {
      const response = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data: CreateOrderResponse = await response.json();

      if (!response.ok || !data.success || !data.order) {
        const message = data.message ?? "Unable to create the order.";
        setFormError(message);
        toast.error(response.status === 403 ? "Permission denied." : "Validation failed", { description: message });
        if (data.fieldErrors) {
          setFieldErrors(data.fieldErrors);
          // Best-effort: surface per-line validation errors (keys of the
          // form "lines.<index>.<field>", indexed within the submitted
          // startedLines array -- not the full lines array, since blank
          // placeholder rows are dropped before sending) on the matching row.
          const lineErrorPattern = /^lines\.(\d+)\./;
          const startedKeys = startedLines.map((line) => line.key);
          setLines((prev) =>
            prev.map((line) => {
              const startedIndex = startedKeys.indexOf(line.key);
              if (startedIndex === -1) return { ...line, error: null };
              const match = Object.entries(data.fieldErrors ?? {}).find(([key]) => {
                const m = key.match(lineErrorPattern);
                return m && Number(m[1]) === startedIndex;
              });
              return match ? { ...line, error: match[1] } : { ...line, error: null };
            })
          );
        }
        setSubmitting(false);
        return;
      }

      setCreatedOrder(data.order);
      toast.success("Order created", { description: data.order.reference });
      // M56: an order made from an email in the Message inbox is linked to that email (the email leaves the queue).
      if (fromMessageIdRef.current) {
        const messageId = fromMessageIdRef.current;
        fromMessageIdRef.current = null;
        void fetch(`/api/channels/intake/${messageId}/link`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetType: "ORDER", targetId: data.order.id, reviewNotes: "Order created from this email (New order)." }) })
          .then((r) => (r.ok ? null : toast.warning("The order was saved, but the email could not be linked to it. Link it from the Message inbox.")))
          .catch(() => toast.warning("The order was saved, but the email could not be linked to it. Link it from the Message inbox."));
      }
      const bookSaved = (data.costBookUpdates ?? []).filter((u) => u.saved);
      const bookNotSaved = (data.costBookUpdates ?? []).filter((u) => !u.saved);
      if (bookSaved.length > 0) toast.success(`Buying costs updated for ${bookSaved.length} product(s)`, { description: bookSaved.map((u) => `line ${u.lineNumber}: ${u.message}`).join(" · ") });
      if (bookNotSaved.length > 0) toast.warning(`${bookNotSaved.length} cost(s) kept on the order only, not saved to Buying costs`, { description: bookNotSaved.map((u) => `line ${u.lineNumber}: ${u.message}`).join(" · ") });
      learnFromConfirmedOrder(selectedCustomer.id, startedLines);

      if (selectedFiles.length > 0) {
        const initial: DocumentUploadState[] = selectedFiles.map((file) => ({
          file,
          status: "idle",
          message: null,
        }));
        setDocumentUploads(initial);
        for (let i = 0; i < initial.length; i++) {
          // Sequential, not parallel: keeps upload order predictable and
          // the per-file progress list easy to follow, and avoids piling
          // concurrent writes onto the local-disk storage driver for what
          // is, in practice, a handful of files per order.
          await uploadOneDocument(data.order.id, i, initial[i].file);
        }
      }
    } catch {
      setFormError("Could not reach the server. Check your connection and try again.");
      toast.error("Network error", { description: "Could not reach the server. Check your connection and try again." });
    } finally {
      setSubmitting(false);
    }
  }

  if (createdOrder) {
    return (
      <div className="min-h-screen bg-[#F7F8F6]">
        <Sidebar />
        <main className="flex min-h-screen items-center justify-center md:pl-[260px]">
          <div className="w-full max-w-md rounded-xl border border-[#E8EBE6] bg-white p-8 text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-green-50 text-green-600">
              <CheckCircle2 size={28} />
            </div>
            <h1 className="mt-4 text-lg font-bold text-[#17251E]">Order Received</h1>
            <p className="mt-2 text-sm text-gray-500">
              <span className="font-semibold text-gray-700">{createdOrder.reference}</span> has been recorded.
            </p>

            {documentUploads.length > 0 && (
              <div className="mt-4 space-y-2 text-left">
                {documentUploads.map((upload, index) => (
                  <div key={`${upload.file.name}-${index}`} className="rounded-lg bg-gray-50 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[11px] text-gray-600">{upload.file.name}</span>
                      {upload.status === "uploading" && (
                        <Loader2 size={13} className="shrink-0 animate-spin text-gray-500" />
                      )}
                      {upload.status === "success" && (
                        <span className="shrink-0 text-[11px] font-semibold text-green-600">Uploaded</span>
                      )}
                      {upload.status === "error" && (
                        <span className="shrink-0 text-[11px] font-semibold text-red-600">Failed</span>
                      )}
                    </div>
                    {upload.status === "error" && (
                      <div className="mt-1">
                        <p className="text-[11px] text-red-600">{upload.message}</p>
<Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => uploadOneDocument(createdOrder.id, index, upload.file)}
                          className="mt-1 border-red-200 text-red-700 hover:bg-red-100"
                        >
                          Retry Upload
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="mt-6 flex items-center justify-center gap-3">
<Button asChild className="bg-[#173D2E] hover:bg-[#24543F]">
                <Link href={`/orders/${createdOrder.id}`}>View Order</Link>
              </Button>
              <Button asChild variant="outline">
                <Link href="/orders">Back to Orders</Link>
              </Button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F8F6]">
      <Sidebar />

      <main className="min-h-screen md:pl-[260px]">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-[#E8EBE6] bg-white px-4 max-md:pl-18 sm:px-6">
          <div>
            <Trail parts={["Receive", "Orders", "New order"]} />
            <h1 className="text-base font-bold leading-tight text-[#17251E]">New order</h1>
          </div>
          <div className="flex items-center gap-2">
            <Button asChild variant="outline" size="sm" className="text-xs font-semibold text-gray-700">
              <Link href="/orders">
                <ArrowLeft size={14} />
                Back to Orders
              </Link>
            </Button>
<Link href="/search" aria-label="Search orders, customers, products and trips" title="Search" className="inline-flex h-9 w-9 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#173D2E]">
              <Search size={19} />
            </Link>
          </div>
        </header>

        <form onSubmit={handleSubmit} noValidate className="space-y-3 p-4 sm:px-6">
          {repeatBannerText && (
<Alert className="border-[#D9EFE0] bg-[#F0FBF4] text-[#1F7A43]">
              <CheckCircle2 />
              <AlertDescription className="text-xs text-[#1F7A43]">{repeatBannerText}</AlertDescription>
            </Alert>
          )}
          {repeatLoadError && (
<Alert variant="destructive">
              <AlertCircle />
              <AlertDescription className="text-xs">{repeatLoadError}</AlertDescription>
            </Alert>
          )}

          {/* M74: everything about the order, except its products, in this one small section: paste or attach first (it
              fills the rest), then who, when and where. */}
          <section aria-label="Order details" className="rounded-lg border border-[#D5DDD6] bg-white">
            <div className="grid grid-cols-2 gap-x-3 gap-y-2 px-3 py-2.5 lg:grid-cols-6">
              <div className="col-span-2 lg:col-span-4">
                <Label htmlFor="po-text" className={FIELD_LABEL}>Customer&apos;s message or PO text <span className="font-normal text-gray-500">(optional, fills the order for you)</span></Label>
                <div className="flex items-start gap-2">
                  <Textarea
                    id="po-text"
                    value={pastedText}
                    onChange={(event) => setPastedText(event.target.value)}
                    onPaste={(event) => {
                      // Read automatically right after a paste (the pasted text is
                      // not in state yet, so use the clipboard text plus what was there).
                      const clip = event.clipboardData.getData("text");
                      if (!clip.trim()) return;
                      const target = event.currentTarget;
                      const next = (target.value.slice(0, target.selectionStart) + clip + target.value.slice(target.selectionEnd)).slice(0, 5000);
                      setLastAnalysedText(next);
                      void analysePo({ text: next });
                    }}
                    placeholder="Paste the email or WhatsApp message"
                    rows={1}
                    maxLength={5000}
                    className="field-sizing-content max-h-24 min-h-8 flex-1 resize-none px-2.5 py-1.5 text-xs md:text-xs"
                  />
                  {pastedText.trim() !== "" && pastedText !== lastAnalysedText && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={analysing}
                      onClick={() => {
                        setLastAnalysedText(pastedText);
                        void analysePo({ text: pastedText });
                      }}
                      className="h-8 text-[11px]"
                    >
                      {analysing ? <Loader2 size={12} className="animate-spin" /> : null}
                      Read it
                    </Button>
                  )}
                </div>
              </div>

              <div className="col-span-2">
                <span className={FIELD_LABEL}>Documents <span className="font-normal text-gray-500">(optional, up to 20 MB each)</span></span>
                <Label title="PDF, Excel (.xlsx), CSV, photo or text" className="relative flex h-8 cursor-pointer items-center justify-center gap-1.5 overflow-hidden rounded-md border border-dashed border-[#9DB5A5] bg-[#F6FAF7] text-xs font-semibold text-[#24543F] hover:bg-[#E8F3EC] focus-within:ring-2 focus-within:ring-[#1F7A4D]/40">
                  <Upload size={13} aria-hidden />
                  {selectedFiles.length > 0 ? "Attach another" : "Attach PDF, Excel or photo"}
                  <Input
                    type="file"
                    multiple
                    accept=".pdf,.xlsx,.xls,.csv,.tsv,.txt,image/jpeg,image/png,application/pdf,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    className="absolute inset-0 h-full cursor-pointer opacity-0"
                    onChange={(event) => {
                      handleFilesPicked(Array.from(event.target.files ?? []));
                      event.target.value = "";
                    }}
                  />
                </Label>
                {selectedFiles.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {selectedFiles.map((file, index) => (
                      <Badge key={`${file.name}-${index}`} variant="outline" className="gap-1 bg-gray-50 text-[10px] font-normal text-gray-700">
                        <span className="max-w-[140px] truncate" title={file.name}>{file.name}</span>
                        <Button type="button" variant="ghost" size="icon-xs" onClick={() => removeSelectedFile(index)} className="size-4 shrink-0 text-gray-500 hover:text-red-600" aria-label={`Remove ${file.name}`}>
                          <X size={11} />
                        </Button>
                      </Badge>
                    ))}
                  </div>
                )}
              </div>

              <div id="order-customer-card" className="col-span-2 scroll-mt-24">
                <Label htmlFor="customer-search" className={FIELD_LABEL}>Customer <Required /></Label>
                {selectedCustomer ? (
                  <div className="flex h-8 items-center gap-2 rounded-md border border-[#9CCBAE] bg-[#F0F9F3] pl-2.5 pr-1 text-xs">
                    <CheckCircle2 size={13} className="shrink-0 text-[#1F7A4D]" aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-semibold text-[#17251E]" title={selectedCustomer.name}>{selectedCustomer.name}</span>
                    {selectedCustomer.sapCustomerCode && <span className="shrink-0 text-[10px] text-gray-600">{selectedCustomer.sapCustomerCode}</span>}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setSelectedCustomer(null);
                        setCustomerQuery("");
                      }}
                      className="h-6 px-1.5 text-[11px] font-semibold text-[#24543F] hover:text-red-700"
                    >
                      Change
                    </Button>
                  </div>
                ) : (
                  <div className="relative">
                    <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500" aria-hidden />
                    <Input
                      id="customer-search"
                      type="text"
                      value={customerQuery}
                      autoComplete="off"
                      onChange={(event) => {
                        setCustomerQuery(event.target.value);
                        setShowCustomerResults(true);
                      }}
                      onFocus={() => setShowCustomerResults(true)}
                      placeholder="Name or SAP code"
                      className={`${FIELD_INPUT} pl-8`}
                    />
                    {showCustomerResults && customerQuery.trim() !== "" && (
                      <div className="absolute z-30 mt-1 max-h-80 w-full min-w-72 overflow-y-auto rounded-lg border border-gray-200 bg-white shadow-xl">
                        {customerSearchLoading && <p className="px-3 py-2 text-xs text-gray-500">Searching...</p>}
                        {!customerSearchLoading && customerResults.length === 0 && <p className="px-3 py-2 text-xs text-gray-500">No customers found.</p>}
                        {!customerSearchLoading &&
                          groupCustomersByChain(customerResults).map((group) => (
                            <div key={group.chain}>
                              {group.showHeader && (
                                <p className="sticky top-0 border-b border-gray-100 bg-gray-50 px-3 py-1 text-[10px] font-semibold text-gray-600">
                                  {group.chain} ({group.customers.length})
                                </p>
                              )}
                              {group.customers.map((customer) => (
                                <Button
                                  key={customer.id}
                                  type="button"
                                  variant="ghost"
                                  onClick={() => {
                                    setSelectedCustomer(customer);
                                    setShowCustomerResults(false);
                                  }}
                                  className="h-auto w-full justify-between gap-3 rounded-none px-3 py-1.5 text-left text-xs font-normal"
                                >
                                  <span className="min-w-0 truncate font-medium text-gray-900">{customer.name}</span>
                                  <span className="shrink-0 text-[10px] text-gray-500">{[customer.sapCustomerCode, customer.primaryLocation?.city].filter(Boolean).join(" · ") || "No SAP code"}</span>
                                </Button>
                              ))}
                            </div>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div>
                <Label htmlFor="po-reference" className={FIELD_LABEL}>PO number <Required /></Label>
                <Input id="po-reference" type="text" value={customerPoReference} onChange={(event) => setCustomerPoReference(event.target.value)} placeholder="PO-219246" aria-required="true" aria-label="Customer PO reference" className={FIELD_INPUT} />
                {fieldErrors.customerPoReference && <p className={FIELD_ERROR}>{fieldErrors.customerPoReference}</p>}
              </div>

              <div>
                <span className={FIELD_LABEL}>Order date <Required /></span>
                <DatePicker value={orderDate} onValueChange={setOrderDate} placeholder="Pick a date" aria-label="Order date" className={DATE_FIELD} />
                {fieldErrors.orderDate && <p className={FIELD_ERROR}>{fieldErrors.orderDate}</p>}
              </div>

              <div>
                <span className={FIELD_LABEL}>Delivery date <Required /></span>
                <DatePicker value={requestedDeliveryDate} onValueChange={setRequestedDeliveryDate} placeholder="Pick a date" aria-label="Requested delivery date" className={DATE_FIELD} />
                {fieldErrors.requestedDeliveryDate && <p className={FIELD_ERROR}>{fieldErrors.requestedDeliveryDate}</p>}
              </div>

              <div title="Who this order's deal belongs to, not who is typing it in.">
                <Label htmlFor="salesperson" className={FIELD_LABEL}>Salesperson <Required /></Label>
                <Select value={salespersonId || NONE} onValueChange={(value) => setSalespersonId(value === NONE ? "" : value)}>
                  <SelectTrigger id="salesperson" size="sm" className={FIELD_SELECT}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Choose</SelectItem>
                    {salespeople.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldErrors.salespersonId && <p className={FIELD_ERROR}>{fieldErrors.salespersonId}</p>}
              </div>

              {selectedCustomer && locations.length > 0 ? (
                <div className="col-span-2 lg:col-span-1">
                  <Label htmlFor="delivery-location" className={FIELD_LABEL}>Location</Label>
                  <Select value={customerLocationId || NONE} onValueChange={(value) => { const id = value === NONE ? "" : value; setCustomerLocationId(id); fillAddressFromLocation(locations.find((loc) => loc.id === id) ?? null); }}>
                    <SelectTrigger id="delivery-location" size="sm" className={FIELD_SELECT}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>No specific location</SelectItem>
                      {locations.map((location) => (
                        <SelectItem key={location.id} value={location.id}>
                          {location.label ? `${location.label} — ` : ""}
                          {location.addressLine1}, {location.city}
                          {location.isDefault ? " (default)" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              <div className={selectedCustomer && locations.length > 0 ? "col-span-2" : "col-span-2 lg:col-span-3"}>
                <Label htmlFor="delivery-address" className={FIELD_LABEL}>Delivery address <Required />{selectedCustomer && locationsLoading ? <span className="font-normal text-gray-500"> loading...</span> : null}</Label>
                <Input
                  id="delivery-address"
                  type="text"
                  value={deliveryAddress}
                  onChange={(event) => { autoAddressRef.current = null; setDeliveryAddress(event.target.value); }}
                  placeholder="Filled from the customer's location"
                  aria-required="true"
                  aria-label="Delivery address"
                  className={FIELD_INPUT}
                />
                {fieldErrors.deliveryAddress && <p className={FIELD_ERROR}>{fieldErrors.deliveryAddress}</p>}
              </div>

              <div>
                <Label htmlFor="order-source" className={FIELD_LABEL}>Received by</Label>
                <Select value={source} onValueChange={(value) => setSource(value as "EMAIL" | "WHATSAPP" | "MANUAL")}>
                  <SelectTrigger id="order-source" size="sm" className={FIELD_SELECT}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(ORDER_SOURCE_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="col-span-1 lg:col-span-2">
                <Label htmlFor="internal-notes" className={FIELD_LABEL}>Internal notes <span className="font-normal text-gray-500">(staff only)</span></Label>
                <Input id="internal-notes" type="text" value={internalNotes} onChange={(event) => setInternalNotes(event.target.value)} className={FIELD_INPUT} />
              </div>
            </div>
          </section>

          {(analysing || analysis || analysisError) && (
            <Card className="gap-2 rounded-lg border-[#D5DDD6] bg-white px-3 py-2.5 shadow-none" aria-live="polite">
              {analysing && (
                <p className="flex items-center gap-2 text-xs font-medium text-gray-600">
                  <Loader2 size={14} className="animate-spin" /> Reading the order...
                </p>
              )}
              {analysisError && (
                <Alert variant="destructive">
                  <AlertCircle />
                  <AlertDescription className="text-xs">{analysisError}</AlertDescription>
                </Alert>
              )}
              {analysis && !analysing && (
                <div className="space-y-2 text-xs text-gray-700">
                  <p className="flex items-center gap-1.5 font-semibold text-[#17251E]">
                    <CheckCircle2 size={14} className="text-[#315C43]" />
                    Read {analysis.lineCount} line{analysis.lineCount === 1 ? "" : "s"} from the {analysis.sourceLabel}: {analysis.matchedCount} matched to the catalogue
                    {analysis.attentionCount > 0 ? `, ${analysis.attentionCount} marked below for a quick check.` : "."}
                  </p>
                  {analysis.notes.map((note) => (
                    <p key={note} className="text-amber-700">{note}</p>
                  ))}
                  {analysis.customer?.status === "matched" && analysis.customer.note && (
                    <p className="text-amber-700">{analysis.customer.note}</p>
                  )}
                  {analysis.customer?.status === "ambiguous" && !selectedCustomer && (
                    <div>
                      <p className="font-medium text-amber-700">
                        Several customers match &ldquo;{analysis.customer.searchedFor[0]}&rdquo; -- choose the right one:
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {analysis.customer.candidates.map((candidate) => (
                          <Button key={candidate.id} type="button" variant="outline" size="xs" onClick={() => chooseAnalysedCustomer(candidate)} className="text-[11px]">
                            {candidate.name}
                            {candidate.sapCustomerCode ? ` (${candidate.sapCustomerCode})` : ""}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                  {analysis.customer?.status === "not_found" && !selectedCustomer && (
                    <p className="text-amber-800">
                      {analysis.customer.searchedFor.length > 0
                        ? `No customer matching "${analysis.customer.searchedFor[0]}" is on file.`
                        : "The document does not name a customer."}
                    </p>
                  )}
                  {analysis.customer && analysis.customer.status !== "matched" && !selectedCustomer && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
                      <span>Assign it to an existing customer with the search below (e.g. &ldquo;tm bindura&rdquo;), or</span>
                      <Button type="button" size="xs" variant="outline" onClick={() => setCreateCustomerOpen(true)} className="bg-white text-[11px]">
                        Create customer from PO
                      </Button>
                      <span className="text-[11px] text-amber-800">The lines already read are kept either way.</span>
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}

          {/* Order lines */}
          <Card className="gap-0 rounded-lg border-[#D5DDD6] bg-white p-3 shadow-none">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-bold text-[#17251E]">Order lines <span className="ml-1 text-xs font-normal text-gray-600">Products come from the <Link href="/products" target="_blank" className="font-semibold text-[#1F7A4D] hover:underline">Products page</Link>: type a name, SAP code or barcode.</span></h2>
<Button type="button" variant="outline" size="sm" onClick={addLine}>
                <Plus size={14} />
                Add Line
              </Button>
            </div>

            {/* Real-world fix ("Order Lines table should be like an excel,
                width and height, each data field should perfectly fill the
                cells" + "Add Line button should not [get stuck]/should
                stick when screen scrolls"): a real <table>, fixed column
                widths, every input filling its own cell edge-to-edge with
                no card padding around it, grid lines between cells like a
                spreadsheet -- and bounded to a scrollable viewport (rather
                than letting the whole page grow) with its own header row
                AND its own "Add Line" affordance both pinned via `sticky`
                so neither scrolls out of reach while there are many lines. */}
            <div className="mt-2 border border-[#C9D2C9]">
              <Table className="min-w-[820px] table-fixed border-collapse text-xs">
                <colgroup>
                  <col style={{ width: 32 }} />
                  <col style={{ width: canSeeCosts ? "18%" : "24%" }} />
                  <col style={{ width: canSeeCosts ? "18%" : "30%" }} />
                  <col style={{ width: canSeeCosts ? "8%" : "10%" }} />
                  <col style={{ width: canSeeCosts ? "8%" : "10%" }} />
                  <col style={{ width: canSeeCosts ? "11%" : "13%" }} />
                  <col style={{ width: canSeeCosts ? "11%" : "13%" }} />
                  {canSeeCosts && <col style={{ width: "13%" }} />}
                  {canSeeCosts && <col style={{ width: "13%" }} />}
                  <col style={{ width: 32 }} />
                </colgroup>
                <TableHeader>
                  <TableRow>
                    <TableHead className="px-1 text-center">#</TableHead>
                    <TableHead className="px-2 text-left">Product</TableHead>
                    <TableHead className="px-2 text-left">Description (PO) *</TableHead>
                    <TableHead className="px-2 text-left">Qty *</TableHead>
                    <TableHead className="px-2 text-left">Unit *</TableHead>
                    <TableHead className="px-2 text-left">Unit Price *</TableHead>
                    <TableHead className="px-2 text-left">Total</TableHead>
                    {canSeeCosts && <TableHead className="px-2 text-left">Unit Cost *</TableHead>}
                    {canSeeCosts && <TableHead className="px-2 text-left">Total Cost</TableHead>}
                    <TableHead className="px-2 py-2" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lines.map((line, index) => (
                    <Fragment key={line.key}>
                      <TableRow id={`order-line-${line.key}`} style={line.productId ? productRowStyle(line.productQuery || line.originalProductDescription) : undefined} className="scroll-mt-24 bg-white align-top">
                        <TableCell className="px-1 py-2 text-center text-[11px] font-semibold text-gray-700">
                          {index + 1}
                        </TableCell>
                        <TableCell className="relative p-0">
                          <Input
                            type="text"
                            value={line.productQuery}
                            onChange={(event) => handleProductQueryChange(line.key, event.target.value)}
                            onFocus={() => {
                              if (line.productId) chosenNames.current[line.key] = line.productQuery;
                              // Re-run the search every time the field is entered, so
                              // leaving and coming back never leaves a dead dropdown.
                              const query = line.productQuery.trim() || (line.productId ? "" : line.originalProductDescription.trim());
                              if (query) handleProductQueryChange(line.key, line.productQuery.trim() ? line.productQuery : query, { keepQuery: !line.productQuery.trim() });
                              else updateLine(line.key, { showSuggestions: true });
                            }}
                            // Clicking or scrolling the list never takes the cursor from this box (AnchoredDropdown), so a
                            // blur means the person left it. No timer: one left over from a moment ago closed the list again.
                            onBlur={() => leaveProductBox(line)}
                            onKeyDown={(event) => {
                              if (event.key === "Escape") return updateLine(line.key, { showSuggestions: false });
                              if (!line.showSuggestions || line.suggestions.length === 0) return;
                              const at = activeOption?.key === line.key ? activeOption.at : -1;
                              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                event.preventDefault();
                                const next = event.key === "ArrowDown" ? Math.min(at + 1, line.suggestions.length - 1) : Math.max(at - 1, 0);
                                setActiveOption({ key: line.key, at: next });
                                document.getElementById(`product-option-${line.key}-${next}`)?.scrollIntoView({ block: "nearest" });
                              } else if (event.key === "Enter") {
                                event.preventDefault();
                                if (at >= 0 && line.suggestions[at]) selectProduct(line.key, line.suggestions[at]);
                              }
                            }}
                            role="combobox"
                            aria-expanded={line.showSuggestions}
                            aria-controls={`product-options-${line.key}`}
                            aria-activedescendant={activeOption?.key === line.key && line.showSuggestions ? `product-option-${line.key}-${activeOption.at}` : undefined}
                            placeholder="SAP code, name or barcode..."
                            aria-autocomplete="list"
                            className={CELL_INPUT}
                          />
                          {line.showSuggestions && (line.suggestions.length > 0 || productSearchMeta[line.key]?.query || (canManageCatalogue && (line.productQuery.trim() || line.originalProductDescription.trim()))) && (
                            <AnchoredDropdown id={`product-options-${line.key}`} role="listbox" ariaLabel="Matching products">
                              {productSearchMeta[line.key]?.query && (
                                <p className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-gray-100 bg-gray-50 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-gray-500">
                                  <span>
                                    {productSearchMeta[line.key]!.loading
                                      ? "Searching..."
                                      : `${productSearchMeta[line.key]!.total} product${productSearchMeta[line.key]!.total === 1 ? "" : "s"} match "${productSearchMeta[line.key]!.query}"`}
                                  </span>
                                  {!productSearchMeta[line.key]!.loading && productSearchMeta[line.key]!.total > line.suggestions.length && (
                                    <span className="normal-case tracking-normal text-gray-500">best {line.suggestions.length} shown -- add a word to narrow</span>
                                  )}
                                </p>
                              )}
                              {!productSearchMeta[line.key]?.loading && productSearchMeta[line.key]?.query && line.suggestions.length === 0 && (
                                <p className="px-3 py-3 text-xs text-gray-500">Nothing in Products is like &ldquo;{productSearchMeta[line.key]!.query}&rdquo;. Try the item name or the SAP code.</p>
                              )}
                              {line.suggestions.map((product, at) => (
                                <Button
                                  key={product.id}
                                  id={`product-option-${line.key}-${at}`}
                                  aria-selected={activeOption?.key === line.key && activeOption.at === at}
                                  type="button"
                                  variant="ghost"
                                  role="option"
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => selectProduct(line.key, product)}
                                  className="h-auto w-full min-w-0 shrink-0 flex-col items-start gap-0 whitespace-normal rounded-none border-b border-gray-50 bg-white px-3 py-2 text-left text-xs font-normal hover:bg-[#EEF3EF] aria-selected:bg-[#DCEBDF]"
                                >
                                  <p className="w-full whitespace-normal break-words font-medium text-gray-900">
                                    <HighlightMatch text={product.itemName} query={productSearchMeta[line.key]?.query ?? ""} />
                                  </p>
                                  <p className="text-[10px] text-gray-500">
                                    {product.sapItemCode}
                                    {productUnit(product) ? ` · ${productUnit(product)}` : ""}
                                  </p>
                                </Button>
                              ))}
                              {canManageCatalogue && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => {
                                    updateLine(line.key, { showSuggestions: false });
                                    setProductDialogLineKey(line.key);
                                  }}
                                  className="h-auto w-full justify-start rounded-none bg-gray-50 px-3 py-2 text-left text-[11px] font-medium text-[#173D2E] hover:bg-[#EEF3EF]"
                                >
                                  + Not in the catalogue? Add it from SAP
                                </Button>
                              )}
                            </AnchoredDropdown>
                          )}
                          {line.productId ? (
                            <p className="truncate px-2 pb-1 text-[10px] text-[#24543F]" title={line.matchNote ?? undefined}>
                              {line.sapItemCodeSnapshot ?? "From Products"}
                              {line.matchNote && <span className="text-gray-500"> · {line.matchNote}</span>}
                            </p>
                          ) : line.originalProductDescription.trim() ? (
                            <div className="px-2 pb-1.5 text-[10px]">
                              <p className="font-semibold text-amber-800">{line.closest.length > 0 ? "Which one is it?" : "Choose the product from the list"}</p>
                              {line.closest.slice(0, 3).map((product) => (
                                <button
                                  key={product.id}
                                  type="button"
                                  onClick={() => selectProduct(line.key, product)}
                                  title={product.why}
                                  className="mt-0.5 block w-full truncate rounded border border-amber-200 bg-amber-50 px-1.5 py-1 text-left text-[11px] text-gray-900 hover:border-[#24543F] hover:bg-[#EEF3EF]"
                                >
                                  {product.itemName.replace(/\s+/g, " ").trim()} <span className="text-gray-500">{product.sapItemCode}{product.why ? ` · ${product.why}` : ""}</span>
                                </button>
                              ))}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="p-0">
                          <Input
                            type="text"
                            value={line.originalProductDescription}
                            onChange={(event) =>
                              updateLine(line.key, { originalProductDescription: event.target.value })
                            }
                            placeholder="e.g. Apples G/D Econ 1.5kg"
                            className={CELL_INPUT}
                          />
                        </TableCell>
                        <TableCell className="p-0">
                          <Input
                            type="text"
                            inputMode="decimal"
                            value={line.requestedQuantity}
                            onChange={(event) => {
                              const qty = event.target.value;
                              // A typed total stays the source of truth: the unit cost follows the new quantity.
                              if (line.totalCostTyped !== "") updateLine(line.key, { requestedQuantity: qty, unitCost: unitCostFromTotal(qty, line.totalCostTyped) ?? "" });
                              else updateLine(line.key, { requestedQuantity: qty });
                            }}
                            placeholder="10"
                            className={CELL_INPUT}
                          />
                        </TableCell>
                        <TableCell className="p-0">
                          <Input
                            type="text"
                            value={line.requestedUnitCode}
                            onChange={(event) => updateLine(line.key, { requestedUnitCode: event.target.value, unitAutoFilled: false })}
                            placeholder="KG / EA"
                            className={CELL_INPUT}
                          />
                        </TableCell>
                        <TableCell className="p-0">
                          {/* Real-world fix ("customer price should
                              automatically fil[l] with customer price (Unit
                              price)... remove this column: Customer
                              Price"): renamed from "Customer's Price" now
                              that it's prefilled from Willsgrove's own
                              price list (the price lookup above)
                              rather than always requiring the operator to
                              type a figure copied from the customer's PO
                              -- still fully editable, and still submitted
                              as the same customerUnitPrice field as
                              before. */}
                          <Input
                            type="text"
                            inputMode="decimal"
                            value={line.customerUnitPrice}
                            onChange={(event) =>
                              updateLine(line.key, { customerUnitPrice: event.target.value, priceAutoFilled: false, priceListHint: null })
                            }
                            placeholder="Required"
                            required
                            aria-required="true"
                            className={CELL_INPUT}
                          />
                          {line.priceListHint && (
                            <p title={line.priceListHint} className={`px-2 pb-1 text-[10px] ${line.priceAutoFilled ? "truncate text-[#24543F]" : "whitespace-normal leading-tight text-amber-700"}`}>{line.priceListHint}</p>
                          )}
                        </TableCell>
                        <TableCell className="px-2 py-2 font-semibold tabular-nums text-[#17251E]">
                          {/* Real-world fix: live qty x unit price preview
                              -- see computeLinePreviewTotal's own comment
                              for why this is a client-side-only display
                              value, never OrderLine.lineTotal itself. */}
                          {computeLinePreviewTotal(line.requestedQuantity, line.customerUnitPrice) ?? "--"}
                        </TableCell>
                        {canSeeCosts && (
                          <TableCell className="p-0">
                            {/* Unit cost: filled from Buying costs when the product has one in this line's unit;
                                type it when there is none (or to override it). Clearing the box goes back to the cost on file. */}
                            <Input
                              type="text"
                              inputMode="decimal"
                              value={effectiveUnitCost(line).value}
                              onChange={(event) => updateLine(line.key, { unitCost: event.target.value, totalCostTyped: "", costOverridden: true, saveCostToBook: line.costOverridden ? line.saveCostToBook : false })}
                              placeholder="Required"
                              required
                              aria-required="true"
                              aria-label={`Unit cost, line ${index + 1}`}
                              className={CELL_INPUT}
                            />
                            {effectiveUnitCost(line).auto && (
                              <p className="truncate px-2 pb-1 text-[10px] text-[#24543F]">
                                From Buying costs{line.costOnFile?.matchedBy && line.costOnFile.matchedBy !== "PRODUCT" && line.costOnFile.productName ? ` (${line.costOnFile.productName})` : ""}
                              </p>
                            )}
                            {!effectiveUnitCost(line).auto && line.unitCost.trim() === "" && line.costOnFile && (
                              <p className="truncate px-2 pb-1 text-[10px] text-amber-600">Cost on file is per {line.costOnFile.unitOfMeasure}. Enter the cost for {line.requestedUnitCode.trim() || "this unit"}.</p>
                            )}
                            {!line.costOnFile && line.unitCost.trim() === "" && line.costNote && <p className="truncate px-2 pb-1 text-[10px] text-gray-500" title={line.costNote}>{line.costNote}</p>}
                            {costAbovePrice(line.customerUnitPrice, effectiveUnitCost(line).value) && (
                              <p role="alert" className="whitespace-normal px-2 pb-1 text-[10px] font-semibold text-red-700">Cost is above the unit price.</p>
                            )}
                            {(() => {
                              // A typed cost is always the cost used on this line. Updating Buying costs is a separate,
                              // explicit choice: one click on the button, which can be cancelled before submitting.
                              const offer = costBookOffer(line);
                              if (offer === "HIDE") return null;
                              if (offer !== "OFFER") return <p className="whitespace-normal px-2 pb-1 text-[10px] text-gray-500">{offer}</p>;
                              return (
                                <div className="px-2 pb-1">
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={savingCostKey === line.key}
                                    onClick={() => updateBuyingCostNow(line, index + 1)}
                                    className="h-auto w-full whitespace-normal border-green-700 px-1.5 py-1 text-left text-[10px] font-medium leading-tight text-green-800 hover:bg-green-50"
                                    aria-label={`Update the Buying cost to ${line.unitCost.trim()}, line ${index + 1}`}
                                  >
                                    {savingCostKey === line.key ? "Saving…" : `Update Buying cost to ${line.unitCost.trim()}`}
                                  </Button>
                                </div>
                              );
                            })()}
                          </TableCell>
                        )}
                        {canSeeCosts && (
                          <TableCell className="p-0">
                            {/* Total cost: quantity x unit cost, or type the total and the unit cost is worked out from it. */}
                            <Input
                              type="text"
                              inputMode="decimal"
                              value={line.totalCostTyped !== "" ? line.totalCostTyped : (totalCost(line.requestedQuantity, effectiveUnitCost(line).value) ?? "")}
                              onChange={(event) => {
                                const typed = event.target.value;
                                const unit = unitCostFromTotal(line.requestedQuantity, typed);
                                updateLine(line.key, { totalCostTyped: typed, unitCost: unit ?? "", costOverridden: true, saveCostToBook: line.costOverridden ? line.saveCostToBook : false });
                              }}
                              placeholder="Total"
                              aria-label={`Total cost, line ${index + 1}`}
                              className={CELL_INPUT}
                            />
                          </TableCell>
                        )}
                        <TableCell className="px-1 py-2 text-center">
                          {lines.length > 1 && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              onClick={() => removeLine(line.key)}
                              className="text-gray-500 hover:text-red-600"
                              aria-label={`Remove line ${index + 1}`}
                            >
                              <Trash2 size={14} />
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                      {line.parseNote && (
                        <TableRow className="border-b border-gray-100">
                          <TableCell />
                          <TableCell colSpan={canSeeCosts ? 9 : 7} className="bg-amber-50 px-2 py-1.5 text-[11px] font-medium text-amber-900">
                            {line.parseNote}
                          </TableCell>
                        </TableRow>
                      )}
                      {line.error && (
                        <TableRow className="border-b border-gray-100">
                          <TableCell />
                          <TableCell colSpan={canSeeCosts ? 9 : 7} className="px-2 py-1 text-[11px] text-red-600">
                            {line.error}
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  ))}
                </TableBody>
                <TableFooter className="bg-white">
                  <TableRow>
                    <TableCell colSpan={canSeeCosts ? 10 : 8} className="border-t border-gray-200 bg-white p-0">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={addLine}
                        className="h-auto w-full justify-start rounded-none px-3 py-2.5 text-[11px] font-semibold text-gray-600"
                      >
                        <Plus size={14} />
                        Add Line
                      </Button>
                    </TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </div>

            {lossCount > 0 && (
              <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900">
                <p className="font-semibold">Buying cost is above the selling price on {lossCount} line{lossCount === 1 ? "" : "s"}: the contribution would be negative.</p>
                <p className="mt-1">
                  {lossLines.slice(0, 8).map((line) => `${line.originalProductDescription.trim() || "(no description)"} (price ${line.customerUnitPrice.trim()}, cost ${effectiveUnitCost(line).value.trim()})`).join(" · ")}
                  {lossCount > 8 ? ` · and ${lossCount - 8} more` : ""}
                </p>
                <p className="mt-1 text-red-800">Check the unit (a cost per KG against a price per pack is a common cause), the price list and the buying cost. You can still save if the price is right.</p>
              </div>
            )}

            {/* Milestone 31: gross contribution on goods (selling total - buying total), for people allowed to see costs.
                A line without a price or a cost is left out of the contribution and counted, never treated as zero. */}
            {canSeeCosts && getStartedLines(lines).length > 0 && (() => {
              const f = orderFinancials(getStartedLines(lines).map((line) => ({ quantity: line.requestedQuantity, unitPrice: line.customerUnitPrice, unitCost: effectiveUnitCost(line).value || null })));
              return (
                <div className="mt-2 grid gap-x-3 gap-y-1 rounded-md bg-[#F4F8F5] px-3 py-2 text-xs sm:grid-cols-4" aria-label="Order contribution">
                  <div><div className="text-gray-500">Selling total</div><div className="text-sm font-semibold tabular-nums text-[#17251E]">{moneyText(f.sellingTotal)}</div></div>
                  <div><div className="text-gray-500">Buying total</div><div className="text-sm font-semibold tabular-nums text-[#17251E]">{moneyText(f.buyingTotal)}</div></div>
                  <div><div className="text-gray-500">Gross contribution</div><div className={`text-sm font-semibold tabular-nums ${f.grossContribution?.startsWith("-") ? "text-red-700" : "text-[#17251E]"}`}>{f.grossContribution === null ? "--" : moneyText(f.grossContribution)}</div></div>
                  <div><div className="text-gray-500">Gross contribution %</div><div className="text-sm font-semibold tabular-nums text-[#17251E]">{f.grossContributionPercent === null ? "--" : `${Number(f.grossContributionPercent).toFixed(2)}%`}</div></div>
                  <p className="text-[11px] text-gray-500 sm:col-span-4">
                    {f.complete ? "All lines have a unit price and a unit cost." : `Partial: ${[f.linesWithoutPrice ? `${f.linesWithoutPrice} line(s) without a unit price` : "", f.linesWithoutCost ? `${f.linesWithoutCost} line(s) without a unit cost` : ""].filter(Boolean).join(", ")}; the contribution covers only lines with both.`} Goods only: trip cash (fuel, tolls, allowances) is taken off later, per trip.
                  </p>
                </div>
              );
            })()}

            {/* Real-world fix ("Do not show outdated development-milestone
                messages to users"): the underlying point -- a customer's
                submitted price is never the approved selling price -- is
                still true and worth keeping; only the "milestone" framing
                was internal-process language that didn't belong here. */}
            <p className="mt-2 text-[11px] text-gray-600">
              Note: a customer&apos;s submitted price is set here, but is never treated as the approved selling
              price -- approval is a separate, later step.
            </p>
</Card>

          {/* Submit -- sticky so the button and the reason it can't submit
              stay on screen however long the order is. */}
          <div className="sticky bottom-0 z-20 space-y-2 border-t border-[#D5DDD6] bg-[#F7F8F6]/95 py-2 backdrop-blur">
          {formError && (
            <Alert variant="destructive" role="alert">
              <AlertCircle />
              <AlertDescription className="text-xs">{formError}</AlertDescription>
            </Alert>
          )}
          <div className="flex items-center justify-end gap-3">
<Button asChild variant="outline">
              <Link href="/orders">Cancel</Link>
            </Button>
            <Button type="submit" disabled={submitting} className="bg-[#173D2E] hover:bg-[#24543F]">
              {submitting && <Loader2 className="animate-spin" />}
              {submitting ? "Submitting..." : "Submit Order"}
            </Button>
          </div>
          </div>
        </form>
        {customerDraft && createCustomerOpen && (
          <QuickCreateCustomerDialog open={createCustomerOpen} onOpenChange={setCreateCustomerOpen} initial={customerDraft} onCreated={applyCreatedCustomer} />
        )}
        {productDialogLineKey && (
          <QuickCreateProductDialog
            open
            onOpenChange={(open) => {
              if (!open) setProductDialogLineKey(null);
            }}
            initialName={(() => {
              const l = lines.find((x) => x.key === productDialogLineKey);
              return l?.productQuery.trim() || l?.originalProductDescription.trim() || "";
            })()}
            initialUnit={lines.find((x) => x.key === productDialogLineKey)?.requestedUnitCode ?? ""}
            onCreated={(product) => applyCreatedProduct(productDialogLineKey, product)}
          />
        )}
      </main>
    </div>
  );
}
