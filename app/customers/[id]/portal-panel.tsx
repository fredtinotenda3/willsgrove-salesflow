"use client";

import { askConfirm } from "@/lib/ui/ask-store";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Copy, KeyRound, Loader2 } from "lucide-react";
import { toast } from "sonner";
import type { PortalAccountView } from "@/lib/portal/accounts";

type Res = { success?: boolean; message?: string; link?: string; expiresAt?: string; kind?: string };

const DT = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Harare", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const when = (iso: string | null) => (iso ? DT.format(new Date(iso)) : "never");

/**
 * Milestone 54 -- staff panel for this customer's portal login (one login per SAP customer / branch).
 * Email is not set up yet, so a link is shown here once and staff send it to the customer themselves.
 */
export function CustomerPortalPanel({ customerId, customerActive, account, pricesVisible, portalAddress }: { customerId: string; customerActive: boolean; account: PortalAccountView | null; pricesVisible: boolean; portalAddress: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; expiresAt: string; kind: string } | null>(null);
  const [email, setEmail] = useState(account?.email ?? "");
  const [name, setName] = useState(account?.name ?? "");
  const [editing, setEditing] = useState(false);

  async function call(key: string, url: string, body: unknown, done?: (r: Res) => void) {
    setBusy(key);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const r = (await res.json().catch(() => null)) as Res | null;
      if (!res.ok || !r?.success) {
        toast.error(r?.message ?? "That did not work.");
        return;
      }
      done?.(r);
      router.refresh();
    } catch {
      toast.error("That did not work. Check your connection.");
    } finally {
      setBusy(null);
    }
  }

  const showLink = (r: Res) => r.link && setLink({ url: r.link, expiresAt: r.expiresAt ?? "", kind: r.kind ?? "INVITE" });
  const field = "mt-1 block w-full rounded-lg border border-[#D9DED7] px-3 py-2 text-sm font-normal";
  const button = "flex min-h-10 items-center gap-1.5 rounded-lg border border-[#D9DED7] px-3 text-sm font-semibold text-[#3D4A42] hover:bg-[#F1F5F1] disabled:opacity-60";

  return (
    <div className="space-y-4 text-sm">
      <p className="text-xs text-[#5E6B63]">
        Customers sign in at <span className="font-mono text-[#17251E]">{portalAddress}</span> (the invitation link signs them in the first time).
      </p>
      {link ? (
        <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
          <p className="font-semibold text-emerald-900">
            {link.kind === "RESET" ? "Password link" : "Invitation link"} — send it to the customer yourself. It works once and is shown only now.
          </p>
          <div className="mt-2 flex gap-2">
            <input readOnly value={link.url} aria-label="Link" className="min-w-0 flex-1 rounded border border-emerald-200 bg-white px-2 py-1.5 font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className={button} onClick={() => navigator.clipboard.writeText(link.url).then(() => toast.success("Link copied."), () => toast.error("Copy failed; select the link and copy it."))}>
              <Copy className="h-4 w-4" aria-hidden />
              Copy
            </button>
          </div>
          <p className="mt-1 text-xs text-emerald-900">Expires {when(link.expiresAt)}.</p>
        </div>
      ) : null}

      {!account ? (
        customerActive ? (
          <form
            className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              void call("invite", `/api/customers/${customerId}/portal`, { action: "invite", email, name }, showLink);
            }}
          >
            <label className="block font-semibold text-[#17251E]">
              Contact name
              <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} className={field} />
            </label>
            <label className="block font-semibold text-[#17251E]">
              Email (one per branch)
              <input required type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
            </label>
            <button type="submit" disabled={busy !== null} className="flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[#173D2E] px-4 font-semibold text-white disabled:opacity-60">
              {busy === "invite" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <KeyRound className="h-4 w-4" aria-hidden />}
              Invite
            </button>
          </form>
        ) : (
          <p className="text-[#5E6B63]">Only active customers can be invited to the portal.</p>
        )
      ) : (
        <>
          <dl className="grid gap-2 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-[#5E6B63]">Login</dt>
              <dd className="font-semibold text-[#17251E]">
                {account.name} · {account.email}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[#5E6B63]">Status</dt>
              <dd className="font-semibold text-[#17251E]">
                {account.status === "ACTIVE" ? "Active" : account.status === "INVITED" ? "Invited, password not set yet" : "Disabled"} · last sign-in {when(account.lastLoginAt)}
              </dd>
            </div>
            {account.openLink ? (
              <div className="sm:col-span-2 text-xs text-[#5E6B63]">
                An unused {account.openLink.kind === "INVITE" ? "invitation" : "password"} link is open until {when(account.openLink.expiresAt)}. A new link replaces it.
              </div>
            ) : null}
          </dl>

          {editing ? (
            <form
              className="grid gap-3 sm:grid-cols-[1fr_1fr_auto_auto] sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                void call("contact", `/api/portal-accounts/${account.id}`, { action: "contact", email, name }, () => setEditing(false));
              }}
            >
              <label className="block font-semibold text-[#17251E]">
                Contact name
                <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} className={field} />
              </label>
              <label className="block font-semibold text-[#17251E]">
                Email
                <input required type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
              </label>
              <button type="submit" disabled={busy !== null} className={button}>
                Save
              </button>
              <button type="button" onClick={() => setEditing(false)} className={button}>
                Cancel
              </button>
              <p className="text-xs text-[#5E6B63] sm:col-span-4">Changing the email signs the customer out everywhere.</p>
            </form>
          ) : (
            <div className="flex flex-wrap gap-2">
              {account.status !== "DISABLED" ? (
                <button type="button" disabled={busy !== null} className={button} onClick={() => call("link", `/api/portal-accounts/${account.id}`, { action: "link" }, showLink)}>
                  <KeyRound className="h-4 w-4" aria-hidden />
                  {account.status === "INVITED" ? "New invitation link" : "Password reset link"}
                </button>
              ) : null}
              <button type="button" disabled={busy !== null} className={button} onClick={() => setEditing(true)}>
                Change contact
              </button>
              {account.status === "DISABLED" ? (
                <button type="button" disabled={busy !== null} className={button} onClick={() => call("enable", `/api/portal-accounts/${account.id}`, { action: "enable" })}>
                  Enable login
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy !== null}
                  className={`${button} text-red-800`}
                  onClick={async () => {
                    if (await askConfirm({ title: "Disable this portal login?", description: "The customer is signed out at once and open links stop working.", confirmLabel: "Disable login", destructive: true })) void call("disable", `/api/portal-accounts/${account.id}`, { action: "disable" });
                  }}
                >
                  Disable login
                </button>
              )}
            </div>
          )}
        </>
      )}

      <label className="flex items-start gap-2 border-t border-[#EEF2EE] pt-3">
        <input
          type="checkbox"
          checked={pricesVisible}
          disabled={busy !== null}
          onChange={(e) => call("prices", `/api/customers/${customerId}/portal`, { action: "prices", visible: e.target.checked })}
          className="mt-0.5 h-4 w-4"
        />
        <span>
          <span className="font-semibold text-[#17251E]">Show this customer&apos;s price list prices in the portal</span>
          <span className="block text-xs text-[#5E6B63]">Off: the customer sees products and quantities only. Prices are ex-VAT estimates; the SAP invoice is final.</span>
        </span>
      </label>
    </div>
  );
}
