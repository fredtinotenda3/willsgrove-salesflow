/** Milestone 20 -- small fetch helper for the Prices screens. Never optimistic: screens show what the server returns. */
export type ApiResult<T = Record<string, unknown>> = { ok: boolean; message: string; data: T };

export async function api<T = Record<string, unknown>>(url: string, method: "GET" | "POST" | "PATCH" | "DELETE", body?: unknown): Promise<ApiResult<T>> {
  try {
    const response = await fetch(url, { method, cache: "no-store", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    let data = {} as T & { success?: boolean; message?: string };
    try {
      data = (await response.json()) as T & { success?: boolean; message?: string };
    } catch {
      /* non-JSON error page */
    }
    return { ok: response.ok && data.success === true, message: typeof data.message === "string" ? data.message : response.ok ? "" : "The request failed.", data };
  } catch {
    return { ok: false, message: "Could not reach the server.", data: {} as T };
  }
}

/** 2 decimals, up to 4 when the price needs them (0.0450). */
export const money = (value: string | null | undefined): string => {
  if (value === null || value === undefined) return "—";
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 }) : value;
};
