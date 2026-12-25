"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";

export function SignOutButton() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await fetch("/api/portal/logout", { method: "POST" }).catch(() => null);
        router.replace("/portal/login");
        router.refresh();
      }}
      className="flex min-h-10 items-center gap-1.5 rounded-lg border border-[#D9DED7] px-3 text-sm font-semibold text-[#3D4A42] hover:bg-[#F1F5F1] disabled:opacity-60"
    >
      <LogOut className="h-4 w-4" aria-hidden />
      Sign out
    </button>
  );
}
