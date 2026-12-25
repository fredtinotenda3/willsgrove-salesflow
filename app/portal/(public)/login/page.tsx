"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { PublicShell } from "../shell";

/** Milestone 54 -- customer portal sign-in. */
export default function PortalLoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/portal/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
      const body = (await res.json().catch(() => null)) as { success?: boolean; message?: string } | null;
      if (res.ok && body?.success) {
        router.replace("/portal");
        router.refresh();
        return;
      }
      setError(body?.message ?? "Sign-in failed. Try again.");
    } catch {
      setError("Sign-in failed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PublicShell title="Sign in" intro="Order from Willsgrove and follow your orders.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <label className="block text-sm font-semibold text-[#17251E]">
          Email
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 block w-full rounded-lg border border-[#D9DED7] px-3 py-2.5 font-normal" />
        </label>
        <label className="block text-sm font-semibold text-[#17251E]">
          Password
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="mt-1 block w-full rounded-lg border border-[#D9DED7] px-3 py-2.5 font-normal" />
        </label>
        {error ? (
          <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        ) : null}
        <button type="submit" disabled={busy} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#173D2E] px-4 py-2.5 font-semibold text-white disabled:opacity-60">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
          Sign in
        </button>
        <p className="text-center text-sm">
          <Link href="/portal/forgot" className="text-[#1F7A4D] hover:underline">
            Forgotten your password?
          </Link>
        </p>
      </form>
    </PublicShell>
  );
}
