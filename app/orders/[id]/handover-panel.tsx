"use client";

import { toast } from "sonner";
import { useEffect, useState } from "react";
import { Clipboard, Download, FileSpreadsheet, FileText, Loader2, Mail, RefreshCw } from "lucide-react";
import { SAP_INVOICING_EMAIL } from "@/lib/handover/recipients";

/**
 * Milestone 2C, reworked in Milestone 3C (SAP Invoice Handover
 * Specification). The one client-rendered "island" on an otherwise async
 * Server Component page (app/orders/[id]/page.tsx stays a Server
 * Component for everything else -- see that file's module comment).
 * Manual, per-order handover generation only, per the approved scope:
 * no automatic-on-confirm, no scheduled/batch run. Every click is a
 * real, append-only OrderHandover row (never overwritten, never
 * deduplicated), so this panel always re-fetches the list after a
 * successful generate rather than optimistically inserting a row.
 *
 * Milestone 3C: takes `readyToInvoice` (a derived boolean computed
 * server-side on the page, same pattern 3B established for
 * PickingPanel's `canAuthorize` -- never the full order object) and
 * disables the three Generate buttons with an explanation when it's
 * false, so a user sees *why* up front rather than clicking through to a
 * 409 the server already enforces (lib/handover/build-handover-rows.ts's
 * hard gate). This is UX only -- the real enforcement is server-side and
 * stays that way regardless of what this prop says.
 */

type HandoverFormat = "EXCEL" | "CSV" | "CLIPBOARD";

type HandoverListEntry = {
  id: string;
  /** Nullable only for a handover generated before Milestone 3C added this field. */
  reference: string | null;
  format: HandoverFormat;
  lineCount: number;
  matchedLineCount: number;
  unmatchedLineCount: number;
  originalFileName: string | null;
  fileSize: number | null;
  createdAt: string;
  generatedBy: { id: string; name: string } | null;
  downloadUrl: string | null;
  includesCost: boolean;
};

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await response.json();
    return data !== null && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function formatLabel(format: HandoverFormat): string {
  switch (format) {
    case "EXCEL":
      return "Excel";
    case "CSV":
      return "CSV";
    case "CLIPBOARD":
      return "Clipboard";
  }
}

function formatFileSize(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export default function HandoverPanel({ orderId, readyToInvoice, canSeeCosts = false }: { orderId: string; readyToInvoice: boolean; canSeeCosts?: boolean }) {
  // Unit Cost is management data: offered only to people with the prices permission (the server checks again).
  const [includeCost, setIncludeCost] = useState(true);
  const [handovers, setHandovers] = useState<HandoverListEntry[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [generatingFormat, setGeneratingFormat] = useState<HandoverFormat | null>(null);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [clipboardStatus, setClipboardStatus] = useState<"idle" | "copied" | "copy-failed">("idle");

  const [emailingId, setEmailingId] = useState<string | null>(null);
  const [emailTo, setEmailTo] = useState("");
  const [emailSending, setEmailSending] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailingNowId, setEmailingNowId] = useState<string | null>(null);

  // to: explicit recipients (the "other address" form) or, for the one-click
  // button, the invoicing team's mailbox.
  async function sendEmail(handoverId: string, to: string = emailTo) {
    setEmailSending(true);
    setEmailError(null);
    setEmailingNowId(handoverId);
    try {
      const response = await fetch(`/api/orders/${orderId}/handover/${handoverId}/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to }),
      });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        const message = (body.message as string) ?? "Unable to send this email.";
        setEmailError(message);
        toast.error("Handover not emailed", { description: message });
        return;
      }
      toast.success("Handover emailed", { description: ((body.sentTo as string[]) ?? []).join(", ") });
      setEmailingId(null);
      setEmailTo("");
    } catch {
      setEmailError("Could not reach the server.");
    } finally {
      setEmailSending(false);
      setEmailingNowId(null);
    }
  }

  async function load() {
    setLoading(true);
    setListError(null);
    try {
      const response = await fetch(`/api/orders/${orderId}/handover`, { cache: "no-store" });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        setListError((body.message as string) ?? "Unable to load this order's handovers.");
        return;
      }
      setHandovers((body.handovers as HandoverListEntry[]) ?? []);
    } catch {
      setListError("Could not reach the server.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // Same reasoning as app/orders/intake/[id]/review/page.tsx's mount
    // effect: wrapping in Promise.resolve().then(...) rather than calling
    // load() directly avoids react-hooks/set-state-in-effect's "calling
    // setState synchronously within an effect" lint error, since load()
    // itself calls setState before any await.
    void Promise.resolve().then(() => load());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  async function generate(format: HandoverFormat) {
    setGeneratingFormat(format);
    setGenerateError(null);
    setClipboardStatus("idle");
    try {
      const response = await fetch(`/api/orders/${orderId}/handover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(canSeeCosts ? { format, includeCost } : { format }),
      });
      const body = await readJson(response);
      if (!response.ok || !body.success) {
        const message = (body.message as string) ?? "Unable to generate this handover.";
        setGenerateError(message);
        toast.error("Handover not generated", { description: message });
        return;
      }
      toast.success("Handover generated");

      const handover = body.handover as { clipboardText?: string; downloadUrl?: string };
      if ((format === "EXCEL" || format === "CSV") && handover.downloadUrl) {
        // Start the browser download straight away; the file also stays in "Past handovers".
        const link = document.createElement("a");
        link.href = handover.downloadUrl;
        link.rel = "noopener";
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
      if (format === "CLIPBOARD" && handover.clipboardText) {
        try {
          await navigator.clipboard.writeText(handover.clipboardText);
          setClipboardStatus("copied");
        } catch {
          setClipboardStatus("copy-failed");
          setGenerateError("Generated, but couldn't access the clipboard -- try again or use CSV instead.");
        }
      }

      await load();
    } catch {
      setGenerateError("Could not reach the server.");
      toast.error("Handover not generated", { description: "Could not reach the server." });
    } finally {
      setGeneratingFormat(null);
    }
  }

  return (
    <section className="rounded-xl border border-[#E8EBE6] bg-white p-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-[15px] font-bold text-[#17251E]">SAP Invoice Handover</h2>
          <p className="mt-1 text-xs text-gray-500">
            Generate the order&apos;s authorized picked quantities, with official SAP descriptions, for the invoice
            team.
          </p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-[11px] font-semibold text-gray-600 transition hover:bg-gray-50 disabled:opacity-50"
        >
          <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
          Refresh
        </button>
      </div>

      {!readyToInvoice && (
        <p className="mt-3 text-[11px] text-[#9A6B10]">
          This order isn&apos;t ready yet -- picking must be completed and authorized before a handover can be
          generated.
        </p>
      )}

      {canSeeCosts && (
        <label className="mt-3 flex items-center gap-2 text-[11px] text-gray-600">
          <input type="checkbox" checked={includeCost} onChange={(event) => setIncludeCost(event.target.checked)} className="h-3.5 w-3.5" />
          Include the Unit Cost column (buying cost, management only). A file with costs can be downloaded by price managers but is never emailed.
        </label>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void generate("EXCEL")}
          disabled={generatingFormat !== null || !readyToInvoice}
          className="flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-3 py-2 text-xs font-semibold text-white transition hover:brightness-110 disabled:opacity-50"
        >
          {generatingFormat === "EXCEL" ? <Loader2 size={13} className="animate-spin" /> : <FileSpreadsheet size={13} />}
          Generate Excel
        </button>
        <button
          type="button"
          onClick={() => void generate("CSV")}
          disabled={generatingFormat !== null || !readyToInvoice}
          className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 disabled:opacity-50"
        >
          {generatingFormat === "CSV" ? <Loader2 size={13} className="animate-spin" /> : <FileText size={13} />}
          Generate CSV
        </button>
        <button
          type="button"
          onClick={() => void generate("CLIPBOARD")}
          disabled={generatingFormat !== null || !readyToInvoice}
          className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-2 text-xs font-semibold text-gray-700 transition hover:bg-gray-50 disabled:opacity-50"
        >
          {generatingFormat === "CLIPBOARD" ? <Loader2 size={13} className="animate-spin" /> : <Clipboard size={13} />}
          Copy to clipboard
        </button>
      </div>

      {clipboardStatus === "copied" && (
        <p className="mt-2 text-[11px] font-medium text-[#1F7A43]">
          Copied to your clipboard -- paste it wherever the invoice team needs it next.
        </p>
      )}
      {generateError && <p className="mt-2 text-[11px] text-[#9B3B3B]">{generateError}</p>}

      <div className="mt-5 border-t border-gray-100 pt-4">
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">Past handovers</p>

        {loading && !handovers ? (
          <p className="text-xs text-gray-500">Loading…</p>
        ) : listError ? (
          <p className="text-xs text-[#9B3B3B]">{listError}</p>
        ) : !handovers || handovers.length === 0 ? (
          <p className="text-xs text-gray-500">No handovers generated yet.</p>
        ) : (
          <ul className="space-y-2">
            {handovers.map((handover) => (
              <li key={handover.id} className="flex flex-wrap items-center justify-between rounded-lg border border-gray-100 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-gray-700">
                    {formatLabel(handover.format)}
                    {handover.fileSize !== null && <span className="font-normal text-gray-500"> · {formatFileSize(handover.fileSize)}</span>}
                  </p>
                  {handover.reference && <p className="mt-0.5 text-[10px] font-medium text-gray-500">{handover.reference}</p>}
                  <p className="mt-0.5 text-[10px] text-gray-500">
                    {handover.lineCount} line{handover.lineCount === 1 ? "" : "s"}
                    {handover.unmatchedLineCount > 0 && (
                      <span className="text-[#9A6B10]"> · {handover.unmatchedLineCount} unmatched</span>
                    )}
                    {" · "}
                    {formatDateTime(handover.createdAt)} · {handover.generatedBy?.name ?? "unknown"}
                  </p>
                </div>
                {handover.downloadUrl ? (
                  <div className="flex shrink-0 items-center gap-1.5">
                    {handover.includesCost ? (
                      <span className="text-[10px] font-semibold text-[#9A6B10]">Contains buying costs</span>
                    ) : (
                      <>
                    {/* One click: send this file to the SAP invoicing mailbox. */}
                    <button
                      type="button"
                      disabled={emailSending}
                      onClick={() => void sendEmail(handover.id, SAP_INVOICING_EMAIL)}
                      title={`Send this file to ${SAP_INVOICING_EMAIL}`}
                      className="flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-2.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-[#24543F] disabled:opacity-60"
                    >
                      {emailSending && emailingNowId === handover.id && emailingId !== handover.id ? <Loader2 size={12} className="animate-spin" /> : <Mail size={12} />}
                      Email to invoicing
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEmailError(null);
                        setEmailingId(emailingId === handover.id ? null : handover.id);
                      }}
                      title="Send to another address"
                      className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-[11px] font-semibold text-gray-600 transition hover:bg-gray-50"
                    >
                      Other...
                    </button>
                      </>
                    )}
                    {(!handover.includesCost || canSeeCosts) && (
                    <a
                      href={handover.downloadUrl}
                      className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-[11px] font-semibold text-gray-600 transition hover:bg-gray-50"
                    >
                      <Download size={12} />
                      Download
                    </a>
                    )}
                  </div>
                ) : (
                  <span className="shrink-0 text-[10px] text-gray-500">Not stored</span>
                )}
                {emailingId === handover.id && !handover.includesCost && (
                  <form
                    className="mt-2 flex w-full flex-wrap items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void sendEmail(handover.id);
                    }}
                  >
                    <input
                      type="text"
                      inputMode="email"
                      value={emailTo}
                      onChange={(event) => setEmailTo(event.target.value)}
                      placeholder={`${SAP_INVOICING_EMAIL}, other@... (up to 5, comma-separated)`}
                      aria-label="Recipient email addresses"
                      className="min-w-[220px] flex-1 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs"
                    />
                    <button
                      type="submit"
                      disabled={emailSending || emailTo.trim().length < 3}
                      className="flex items-center gap-1.5 rounded-lg bg-[#173D2E] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                    >
                      {emailSending ? <Loader2 size={12} className="animate-spin" /> : <Mail size={12} />}
                      Send
                    </button>
                    {emailError && <p className="w-full text-[11px] text-[#9B3B3B]">{emailError}</p>}
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
