"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Marks the notices on screen as read once the page has been shown (so the bell clears), without a click. */
export function MarkRead({ ids }: { ids: string[] }) {
  const router = useRouter();
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    void fetch("/api/portal/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: key.split(",") }) })
      .then((r) => (r.ok ? router.refresh() : null))
      .catch(() => null);
  }, [key, router]);
  return null;
}
