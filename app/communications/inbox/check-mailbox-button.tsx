"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, MailSearch } from "lucide-react";
import { toast } from "sonner";

/** M56: reads the orders mailbox now (last 3 days); each email is recorded once, however often it is checked. */
export function CheckMailboxButton({ mailbox, connected }: { mailbox: string; connected: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  if (!connected) {
    return <p className="text-xs text-gray-500">{mailbox} is not connected yet (see docs/integrations/ORDERS-MAILBOX.md).</p>;
  }
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          const res = await fetch("/api/channels/email/check-now", { method: "POST" });
          const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string; check?: { recorded: number; duplicates: number; failed: number; errors: string[] } } | null;
          if (!res.ok || !body?.success || !body.check) return void toast.error(body?.message ?? "The mailbox could not be checked.");
          const { recorded, failed, errors } = body.check;
          if (failed) toast.warning(`${recorded} new email(s); ${failed} could not be read.`, { description: errors.join(" · ") });
          else toast.success(recorded ? `${recorded} new email(s) added to the inbox.` : "No new emails.");
          router.refresh();
        } catch {
          toast.error("The mailbox could not be checked. Check your connection.");
        } finally {
          setBusy(false);
        }
      }}
      className="flex items-center gap-2 rounded-lg bg-[#173D2E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#28583F] disabled:opacity-60"
    >
      {busy ? <Loader2 size={14} className="animate-spin" /> : <MailSearch size={14} />}
      Check {mailbox} now
    </button>
  );
}
