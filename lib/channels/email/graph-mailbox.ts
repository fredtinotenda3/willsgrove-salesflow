import "server-only";
import { timingSafeEqual } from "node:crypto";
import { recordInboundMessage } from "@/lib/channels/intake-review";
import { sniffContentType, validateUploadContent } from "@/lib/storage/content-sniff";

/**
 * M56 -- the orders mailbox (orders@willsgrove.co.zw, Microsoft 365 / Outlook) read through Microsoft Graph.
 *
 * Every customer email to the orders address becomes a Message inbox item (lib/channels/intake-review.ts), exactly as
 * the existing email webhook does: staff review it there and use "Create the order from this email", which reads the
 * PO with the New order reader. Nothing is created automatically -- an email never becomes an order without a person.
 *
 * How mail arrives:
 *  - Graph change notifications (a webhook subscription on the inbox) deliver each new email within seconds;
 *  - a daily check (the Vercel Hobby plan allows one cron run a day) renews the subscription, which Graph expires after
 *    about three days, and re-reads the last 3 days of the inbox so nothing missed by the webhook is lost;
 *  - managers can press "Check the orders mailbox now" in the Message inbox.
 * Reading is idempotent: each email is recorded once, keyed on its Internet message id, however often it is seen.
 * SalesFlow only READS the mailbox. It never marks mail read, moves or deletes it, so people using Outlook see their
 * inbox exactly as before.
 *
 * Access: an Entra ID (Azure AD) app registration with the Mail.Read APPLICATION permission, restricted to this one
 * mailbox by an Exchange application access policy (docs/integrations/ORDERS-MAILBOX.md). Configuration comes from
 * environment variables only; no secret is ever stored in the database or returned to the browser.
 */

export const DEFAULT_ORDERS_MAILBOX = "orders@willsgrove.co.zw";
export const CATCH_UP_DAYS = 3;
const GRAPH = "https://graph.microsoft.com/v1.0";
const SUBSCRIPTION_MINUTES = 4_000; // Graph's limit for mail is 4,230 minutes (just under 3 days)
const RENEW_WHEN_LEFT_MS = 36 * 60 * 60 * 1000;
const MAX_PAGES = 6; // 6 x 50 = up to 300 emails per check
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export type GraphConfig = { tenantId: string; clientId: string; clientSecret: string; mailbox: string; webhookSecret: string | null };
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The configuration, or null while any required setting is missing (the feature then reports "not set up"). */
export function graphConfig(env: NodeJS.ProcessEnv = process.env): GraphConfig | null {
  const tenantId = env.GRAPH_TENANT_ID?.trim();
  const clientId = env.GRAPH_CLIENT_ID?.trim();
  const clientSecret = env.GRAPH_CLIENT_SECRET?.trim();
  if (!tenantId || !clientId || !clientSecret) return null;
  const mailbox = (env.ORDERS_MAILBOX?.trim() || DEFAULT_ORDERS_MAILBOX).toLowerCase();
  const secret = env.GRAPH_WEBHOOK_SECRET?.trim();
  return { tenantId, clientId, clientSecret, mailbox, webhookSecret: secret && secret.length >= 16 ? secret : null };
}

let cachedToken: { key: string; token: string; expiresAt: number } | null = null;

async function accessToken(cfg: GraphConfig, fetchImpl: FetchLike): Promise<string> {
  const key = `${cfg.tenantId}:${cfg.clientId}`;
  if (cachedToken && cachedToken.key === key && cachedToken.expiresAt - 60_000 > Date.now()) return cachedToken.token;
  const res = await fetchImpl(`https://login.microsoftonline.com/${encodeURIComponent(cfg.tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }).toString(),
  });
  const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number; error_description?: string } | null;
  if (!res.ok || !body?.access_token) throw new GraphError(`Microsoft sign-in failed (${res.status})${body?.error_description ? `: ${body.error_description.split("\n")[0]}` : ""}`);
  cachedToken = { key, token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 };
  return body.access_token;
}

export class GraphError extends Error {}

async function graph<T>(cfg: GraphConfig, fetchImpl: FetchLike, url: string, init: RequestInit = {}): Promise<T> {
  const token = await accessToken(cfg, fetchImpl);
  const res = await fetchImpl(url.startsWith("http") ? url : `${GRAPH}${url}`, { ...init, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) } });
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  if (!res.ok) throw new GraphError(`Microsoft Graph ${res.status}${body?.error?.code ? ` ${body.error.code}` : ""}${body?.error?.message ? `: ${body.error.message}` : ""}`);
  return body as T;
}

type GraphMessage = {
  id: string;
  internetMessageId?: string | null;
  subject?: string | null;
  receivedDateTime?: string | null;
  hasAttachments?: boolean;
  from?: { emailAddress?: { address?: string | null; name?: string | null } | null } | null;
  body?: { contentType?: string | null; content?: string | null } | null;
};
type GraphAttachment = { "@odata.type"?: string; id: string; name?: string | null; contentType?: string | null; size?: number; isInline?: boolean; contentBytes?: string | null };

const MESSAGE_FIELDS = "id,internetMessageId,subject,receivedDateTime,hasAttachments,from,body";
const mailboxPath = (cfg: GraphConfig) => `/users/${encodeURIComponent(cfg.mailbox)}`;

/**
 * Attachments kept from an email: the files the order reader can read -- PDF, JPEG/PNG photos, Excel workbooks
 * (.xlsx) and CSV/text files -- judged by the bytes AND the name. A Word document is a zip like .xlsx, and any text
 * file sniffs as text, so the content check alone would let them through.
 */
export function readableAttachment(bytes: Buffer, name: string, mime: string): boolean {
  if (bytes.length === 0 || !validateUploadContent(bytes, mime).ok) return false;
  const kind = sniffContentType(bytes);
  const lower = name.toLowerCase();
  if (kind === "pdf" || kind === "jpeg" || kind === "png") return true;
  if (kind === "zip-based") return lower.endsWith(".xlsx");
  if (kind === "text") return /\.(csv|tsv|txt)$/.test(lower);
  return false;
}

/** Plain text from an email body (HTML bodies are reduced to their text; nothing is rendered). */
export function emailBodyText(body: GraphMessage["body"]): string {
  const raw = body?.content ?? "";
  if ((body?.contentType ?? "").toLowerCase() !== "html") return raw.trim().slice(0, 100_000);
  return raw
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, "  ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 100_000);
}

/**
 * Records one email (by its Graph id) in the Message inbox. Attachments SalesFlow can read (PDF, Excel, CSV, photos,
 * text) are kept; others -- and signature images shown inline -- are listed in the note, never silently lost.
 */
export async function ingestGraphMessage(cfg: GraphConfig, messageId: string, fetchImpl: FetchLike = fetch): Promise<"recorded" | "duplicate" | "skipped"> {
  const m = await graph<GraphMessage>(cfg, fetchImpl, `${mailboxPath(cfg)}/messages/${encodeURIComponent(messageId)}?$select=${MESSAGE_FIELDS}`);
  const from = m.from?.emailAddress?.address?.trim();
  if (!from) return "skipped";
  // Our own outgoing mail (e.g. replies sent from the orders address) is not a customer order.
  if (from.toLowerCase() === cfg.mailbox) return "skipped";

  const attachments: { bytes: Buffer; originalFileName: string; claimedMimeType: string }[] = [];
  const notKept: string[] = [];
  if (m.hasAttachments) {
    const list = await graph<{ value: GraphAttachment[] }>(cfg, fetchImpl, `${mailboxPath(cfg)}/messages/${encodeURIComponent(m.id)}/attachments`);
    for (const a of list.value ?? []) {
      const name = (a.name ?? "attachment").slice(0, 200);
      if (a["@odata.type"] !== "#microsoft.graph.fileAttachment") {
        notKept.push(`${name} (not a file)`);
        continue;
      }
      if (a.isInline && (a.contentType ?? "").startsWith("image/")) continue; // signature logos and the like
      if ((a.size ?? 0) > MAX_ATTACHMENT_BYTES) {
        notKept.push(`${name} (larger than 20 MB)`);
        continue;
      }
      const content = a.contentBytes ?? (await graph<GraphAttachment>(cfg, fetchImpl, `${mailboxPath(cfg)}/messages/${encodeURIComponent(m.id)}/attachments/${encodeURIComponent(a.id)}`)).contentBytes;
      if (!content) {
        notKept.push(`${name} (could not be downloaded)`);
        continue;
      }
      const bytes = Buffer.from(content, "base64");
      const mime = a.contentType ?? "application/octet-stream";
      if (!readableAttachment(bytes, name, mime)) {
        notKept.push(`${name} (a file type SalesFlow cannot read)`);
        continue;
      }
      attachments.push({ bytes, originalFileName: name, claimedMimeType: mime });
    }
  }

  let bodyText = emailBodyText(m.body);
  if (notKept.length) bodyText = `${bodyText}\n\n[SalesFlow: attachments not kept -- ${notKept.join("; ")}. Open the email in Outlook to see them.]`.trim();
  const r = await recordInboundMessage({
    channel: "EMAIL",
    externalMessageId: `graph:${m.internetMessageId ?? m.id}`.slice(0, 500),
    fromAddress: from,
    fromDisplayName: m.from?.emailAddress?.name ?? null,
    subject: m.subject ?? null,
    bodyText,
    rawPayload: { source: "microsoft-graph", mailbox: cfg.mailbox, graphMessageId: m.id, internetMessageId: m.internetMessageId ?? null, attachmentsNotKept: notKept },
    receivedAt: m.receivedDateTime ? new Date(m.receivedDateTime) : new Date(),
    attachments,
  });
  if (!r.ok) throw new GraphError(`The email from ${from} could not be recorded: ${r.message}`);
  return r.duplicate ? "duplicate" : "recorded";
}

export type MailboxCheck = { seen: number; recorded: number; duplicates: number; skipped: number; failed: number; errors: string[] };

/** Reads the inbox for the last `days` days and records every email not already recorded. Safe to run any time. */
export async function checkOrdersMailbox(cfg: GraphConfig, opts: { days?: number; now?: Date; fetchImpl?: FetchLike } = {}): Promise<MailboxCheck> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const since = new Date((opts.now ?? new Date()).getTime() - (opts.days ?? CATCH_UP_DAYS) * 86_400_000).toISOString();
  const out: MailboxCheck = { seen: 0, recorded: 0, duplicates: 0, skipped: 0, failed: 0, errors: [] };
  let url: string | null = `${mailboxPath(cfg)}/mailFolders/inbox/messages?$select=id&$filter=${encodeURIComponent(`receivedDateTime ge ${since}`)}&$orderby=receivedDateTime%20asc&$top=50`;
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const list: { value: { id: string }[]; "@odata.nextLink"?: string } = await graph(cfg, fetchImpl, url);
    for (const { id } of list.value ?? []) {
      out.seen++;
      try {
        const r = await ingestGraphMessage(cfg, id, fetchImpl);
        if (r === "recorded") out.recorded++;
        else if (r === "duplicate") out.duplicates++;
        else out.skipped++;
      } catch (error) {
        out.failed++;
        if (out.errors.length < 5) out.errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    url = list["@odata.nextLink"] ?? null;
  }
  return out;
}

type Subscription = { id: string; resource: string; notificationUrl: string; expirationDateTime: string };

/**
 * Makes sure Graph will notify `notificationUrl` of new inbox mail: renews the existing subscription when less than
 * 36 hours remain, or creates one. Needs GRAPH_WEBHOOK_SECRET (the clientState Graph echoes back, so the webhook can
 * tell genuine notifications from forged ones).
 */
export async function ensureInboxSubscription(cfg: GraphConfig, notificationUrl: string, opts: { now?: Date; fetchImpl?: FetchLike } = {}): Promise<{ action: "created" | "renewed" | "kept"; expiresAt: string }> {
  if (!cfg.webhookSecret) throw new GraphError("GRAPH_WEBHOOK_SECRET is not set (16 characters or more), so live notifications cannot be switched on.");
  if (!/^https:\/\//.test(notificationUrl)) throw new GraphError("Notifications need the site's public https address (APP_BASE_URL).");
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? new Date();
  const resource = `users/${cfg.mailbox}/mailFolders('inbox')/messages`;
  const expiresAt = new Date(now.getTime() + SUBSCRIPTION_MINUTES * 60_000).toISOString();
  const existing = (await graph<{ value: Subscription[] }>(cfg, fetchImpl, "/subscriptions")).value?.find((s) => s.notificationUrl === notificationUrl && s.resource.toLowerCase() === resource.toLowerCase());
  if (existing) {
    if (new Date(existing.expirationDateTime).getTime() - now.getTime() > RENEW_WHEN_LEFT_MS) return { action: "kept", expiresAt: existing.expirationDateTime };
    await graph(cfg, fetchImpl, `/subscriptions/${encodeURIComponent(existing.id)}`, { method: "PATCH", body: JSON.stringify({ expirationDateTime: expiresAt }) });
    return { action: "renewed", expiresAt };
  }
  await graph(cfg, fetchImpl, "/subscriptions", { method: "POST", body: JSON.stringify({ changeType: "created", notificationUrl, resource, expirationDateTime: expiresAt, clientState: cfg.webhookSecret }) });
  return { action: "created", expiresAt };
}

/** Graph notifications carry our clientState; anything else is not from our subscription. Constant-time compare. */
export function isOurNotification(clientState: unknown, cfg: GraphConfig): boolean {
  if (!cfg.webhookSecret || typeof clientState !== "string") return false;
  const a = Buffer.from(clientState);
  const b = Buffer.from(cfg.webhookSecret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The message ids in a Graph notification batch that genuinely come from our subscription. */
export function messageIdsFromNotifications(payload: unknown, cfg: GraphConfig): string[] {
  const value = (payload as { value?: unknown })?.value;
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const n of value.slice(0, 100)) {
    const item = n as { clientState?: unknown; resourceData?: { id?: unknown } };
    if (!isOurNotification(item.clientState, cfg)) continue;
    const id = item.resourceData?.id;
    if (typeof id === "string" && /^[A-Za-z0-9=_\-+/]{10,300}$/.test(id) && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The public address Graph notifies (APP_BASE_URL + the webhook route). */
export function notificationUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const base = env.APP_BASE_URL?.trim().replace(/\/$/, "");
  return base ? `${base}/api/channels/email/graph` : null;
}

/** For tests: forget the cached Microsoft token. */
export function resetGraphTokenCache(): void {
  cachedToken = null;
}
