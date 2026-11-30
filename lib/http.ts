export const MAX_JSON_BODY_CHARS = 20000;

/**
 * Body cap for requests that carry a list of order/quotation/picking/invoice
 * lines. 20,000 characters (the default above, right for single-record
 * forms) is only ~70 order lines, so a normal 150-line PO was rejected with
 * "Request body is too large". The line-level schemas already cap each list
 * (e.g. 200 order lines, each field length-limited), and 200 worst-case
 * lines are ~400,000 characters; 1,000,000 leaves headroom while staying far
 * below the platform's 4.5 MB request limit.
 */
export const MAX_LINE_ITEMS_JSON_BODY_CHARS = 1_000_000;

export type JsonObjectResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string };

export async function readJsonObject(
  request: Request,
  maxChars: number = MAX_JSON_BODY_CHARS
): Promise<JsonObjectResult> {
  let text: string;

  try {
    text = await request.text();
  } catch {
    return { ok: false, message: "Unable to read the request body." };
  }

  if (text.length > maxChars) {
    return { ok: false, message: "Request body is too large." };
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: "Request body must be valid JSON." };
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, message: "Request body must be a JSON object." };
  }

  return { ok: true, body: parsed as Record<string, unknown> };
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidId(value: string): boolean {
  return ID_PATTERN.test(value);
}

/**
 * Milestone 2A: pulled out of app/api/orders/[id]/documents/route.ts
 * (Milestone 0), which had its own private copy, so lib/po-intake.ts can
 * use the exact same rule rather than a second hand-copied version. Only
 * used for display/download purposes -- never to build a filesystem path
 * (see lib/storage/local-disk-driver.ts for why).
 */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "upload";
  return base.slice(0, 200).replace(/[\x00-\x1f]/g, "") || "upload";
}