"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

/**
 * Milestone 17B -- shared "post JSON, show the server's message, refresh"
 * helper for management forms. Never optimistic: figures shown after a
 * change are the ones the server recomputed.
 */
export type JsonResult = { ok: boolean; message: string; data: Record<string, unknown> };

export async function sendJson(url: string, method: "POST" | "PATCH", body: unknown): Promise<JsonResult> {
  try {
    const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = {};
    }
    return { ok: response.ok && data.success === true, message: typeof data.message === "string" ? data.message : response.ok ? "" : "The request failed.", data };
  } catch {
    return { ok: false, message: "Could not reach the server.", data: {} };
  }
}

export function useJsonAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(url: string, method: "POST" | "PATCH", body: unknown, success: string | null, options: { refresh?: boolean } = {}): Promise<JsonResult> {
    setBusy(true);
    setError(null);
    const result = await sendJson(url, method, body);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      toast.error("Not done", { description: result.message });
      return result;
    }
    if (success) toast.success(success);
    if (options.refresh !== false) router.refresh();
    return result;
  }
  return { busy, error, run, setError };
}
