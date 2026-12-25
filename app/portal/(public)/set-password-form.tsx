"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

/** Milestone 54 -- choose a password from an invitation or reset link; signs the customer in on success. */
export function SetPasswordForm({ token, kind, email }: { token: string; kind: "INVITE" | "RESET"; email: string }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/portal/link", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, kind, password }) });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (res.ok && body?.success) {
        router.replace("/portal");
        router.refresh();
        return;
      }
      setError(body?.message ?? "That did not work. Try again.");
    } catch {
      setError("That did not work. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      <label className="block text-sm font-semibold text-[#17251E]">
        New password
        <input type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="pw-help" className="mt-1 block w-full rounded-lg border border-[#D9DED7] px-3 py-2.5 font-normal" />
      </label>
      <p id="pw-help" className="-mt-2 text-xs text-[#5E6B63]">
        At least 10 characters. A short sentence is easy to remember and hard to guess.
      </p>
      <label className="block text-sm font-semibold text-[#17251E]">
        Type it again
        <input type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} className="mt-1 block w-full rounded-lg border border-[#D9DED7] px-3 py-2.5 font-normal" />
      </label>
      {error ? (
        <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#173D2E] px-4 py-2.5 font-semibold text-white disabled:opacity-60">
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
        {kind === "INVITE" ? "Set password and sign in" : "Change password and sign in"}
      </button>
    </form>
  );
}
