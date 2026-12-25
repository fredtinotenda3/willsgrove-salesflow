"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RefreshCw } from "lucide-react";

/** Milestone 52 -- run the invoice ageing check now (managers, administrators, invoice verifiers). */
export function CheckNow() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/invoice-ageing/run", { method: "POST" });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string; result?: { alertsRaised: number; notificationsSent: number } } | null;
      if (res.ok && body?.success && body.result) {
        setMessage(body.result.alertsRaised === 0 ? "Checked. No new reminders were due." : `Checked. ${body.result.alertsRaised} reminder${body.result.alertsRaised === 1 ? "" : "s"} sent.`);
        router.refresh();
      } else {
        setMessage(body?.message ?? "The check could not run. Try again.");
      }
    } catch {
      setMessage("The check could not run. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={run}
        disabled={busy}
        className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#D9DED7] bg-white px-4 py-2 text-xs font-semibold text-[#17251E] hover:bg-[#F7F8F6] disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
        Check now
      </button>
      <p role="status" aria-live="polite" className="text-xs text-[#5E6B63]">
        {message}
      </p>
    </div>
  );
}
